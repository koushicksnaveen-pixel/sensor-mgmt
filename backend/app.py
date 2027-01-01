from flask import Flask, jsonify, request
from flask_cors import CORS
import socket
import threading
import json
import time
import numpy as np
from collections import deque

app = Flask(__name__)
CORS(app)

# ----------------------------------
# SENSOR DATA
# ----------------------------------

latest_data = {
    "accelerometer": None,
    "gyroscope": None,
    "last_update": None
}

acc_history = deque(maxlen=256)
data_lock = threading.RLock()

# ----------------------------------
# BASELINE REFERENCE
# ----------------------------------

baseline = None

VIBRATION_CHANGE_PERCENT = 30.0
FREQUENCY_CHANGE_PERCENT = 20.0

# ----------------------------------
# MANUAL ALERT LIMITS
# ----------------------------------

alert_limits = {
    "vibration": {
        "enabled": False,
        "min": None,
        "max": None
    },
    "frequency": {
        "enabled": False,
        "min": None,
        "max": None
    }
}

# ----------------------------------
# SESSION DATA
# ----------------------------------

monitoring_session = None
completed_session = None
last_session_sample_timestamp = None


# ----------------------------------
# HELPER FUNCTIONS
# ----------------------------------

def copy_limits():
    return json.loads(json.dumps(alert_limits))


def axis_stats(rows):
    result = {}

    for axis in ("x", "y", "z"):
        values = [float(row[axis]) for row in rows]

        result[axis] = {
            "mean": round(float(np.mean(values)), 6) if values else None,
            "min": round(float(np.min(values)), 6) if values else None,
            "max": round(float(np.max(values)), 6) if values else None,
            "count": len(values)
        }

    return result


def magnitude_stats(values):
    return {
        "mean": round(float(np.mean(values)), 6) if values else None,
        "min": round(float(np.min(values)), 6) if values else None,
        "max": round(float(np.max(values)), 6) if values else None,
        "count": len(values),
        "values": [round(float(v), 6) for v in values]
    }


# ----------------------------------
# VIBRATION AND FREQUENCY ANALYSIS
# ----------------------------------

def calculate_metrics(history):

    if len(history) < 64:
        return None

    timestamps = np.array(
        [item["timestamp"] for item in history],
        dtype=np.float64
    )

    x = np.array([item["x"] for item in history], dtype=float)
    y = np.array([item["y"] for item in history], dtype=float)
    z = np.array([item["z"] for item in history], dtype=float)

    seconds = (timestamps - timestamps[0]) / 1e9
    intervals = np.diff(seconds)

    intervals = intervals[intervals > 0]

    if len(intervals) == 0:
        return None

    sample_interval = float(np.median(intervals))

    if sample_interval <= 0:
        return None

    sample_rate = 1.0 / sample_interval

    magnitude = np.sqrt(x ** 2 + y ** 2 + z ** 2)

    vibration_level = float(np.std(magnitude))

    signal = magnitude - np.mean(magnitude)

    uniform_time = np.arange(
        seconds[0],
        seconds[-1],
        sample_interval
    )

    if len(uniform_time) < 64:
        return None

    uniform_signal = np.interp(
        uniform_time,
        seconds,
        signal
    )

    uniform_signal -= np.mean(uniform_signal)

    window = np.hanning(len(uniform_signal))

    fft_values = np.fft.rfft(
        uniform_signal * window
    )

    frequencies = np.fft.rfftfreq(
        len(uniform_signal),
        d=sample_interval
    )

    amplitudes = np.abs(fft_values)

    if len(amplitudes) < 2:
        return None

    peak_index = np.argmax(amplitudes[1:]) + 1

    dominant_frequency = float(frequencies[peak_index])

    return {
        "vibration_level": round(vibration_level, 6),
        "frequency_hz": round(dominant_frequency, 4),
        "sample_rate_hz": round(sample_rate, 4),
        "samples": len(uniform_signal)
    }


# ----------------------------------
# SESSION REPORT GENERATION
# ----------------------------------

def create_session_report(session):

    acc = session["accelerometer"]
    gyro = session["gyroscope"]

    acc_mag = [
        float(np.linalg.norm([r["x"], r["y"], r["z"]]))
        for r in acc
    ]

    gyro_mag = [
        float(np.linalg.norm([r["x"], r["y"], r["z"]]))
        for r in gyro
    ]

    metrics = calculate_metrics(acc)

    signal = []
    spectrum = []

    if acc_mag:

        centered = np.asarray(acc_mag) - np.mean(acc_mag)

        signal = [
            {
                "timestamp": r["timestamp"],
                "value": round(float(v), 6)
            }
            for r, v in zip(acc, centered)
        ]

        if len(centered) >= 64:

            stamps = np.asarray(
                [r["timestamp"] for r in acc],
                dtype=float
            ) / 1e9

            intervals = np.diff(stamps)
            intervals = intervals[intervals > 0]

            if len(intervals):

                rate = 1.0 / float(np.median(intervals))

                amps = np.abs(
                    np.fft.rfft(
                        centered * np.hanning(len(centered))
                    )
                )

                freqs = np.fft.rfftfreq(
                    len(centered),
                    d=1.0 / rate
                )

                spectrum = [
                    {
                        "frequency_hz": round(float(f), 4),
                        "amplitude": round(float(a), 6)
                    }
                    for f, a in zip(freqs[:256], amps[:256])
                ]

    vibration_histogram = []

    if acc_mag:

        hist_values, bin_edges = np.histogram(
            acc_mag,
            bins=min(20, max(5, int(np.sqrt(len(acc_mag)))))
        )

        vibration_histogram = [
            {
                "bin_start": round(float(bin_edges[i]), 6),
                "bin_end": round(float(bin_edges[i + 1]), 6),
                "count": int(hist_values[i])
            }
            for i in range(len(hist_values))
        ]

    manual_alert_count = sum(
        len(event.get("alerts", []))
        for event in session["manual_alert_events"]
    )

    change_detection_count = len(session["change_events"])

    metrics_history = session["metrics_history"]

    vibration_means = [
        item["vibration_variation"]
        for item in metrics_history
        if item.get("vibration_variation") is not None
    ]

    frequency_means = [
        item["dominant_frequency_hz"]
        for item in metrics_history
        if item.get("dominant_frequency_hz") is not None
    ]

    sample_rate_means = [
        item["sample_rate_hz"]
        for item in metrics_history
        if item.get("sample_rate_hz") is not None
    ]

    duration = max(
        0,
        session["stopped_at"] - session["started_at"]
    )

    return {
        "session": {
            "started_at": session["started_at"],
            "stopped_at": session["stopped_at"],
            "duration_seconds": round(duration, 3),
            "accelerometer_samples": len(acc),
            "gyroscope_samples": len(gyro)
        },

        "axis_measurements": axis_stats(acc),
        "rotation_measurements": axis_stats(gyro),

        "acceleration_magnitude": magnitude_stats(acc_mag),
        "gyroscope_magnitude": magnitude_stats(gyro_mag),

        "vibration_variation": (
            metrics["vibration_level"] if metrics else None
        ),

        "vibration_variation_mean": (
            round(float(np.mean(vibration_means)), 6)
            if vibration_means
            else None
        ),

        "dominant_frequency_hz": (
            metrics["frequency_hz"] if metrics else None
        ),

        "dominant_frequency_mean": (
            round(float(np.mean(frequency_means)), 4)
            if frequency_means
            else None
        ),

        "sample_rate_mean_hz": (
            round(float(np.mean(sample_rate_means)), 4)
            if sample_rate_means
            else None
        ),

        "frequency_analysis": spectrum,
        "vibration_signal": signal,
        "vibration_histogram": vibration_histogram,

        "change_detection_events": session["change_events"],
        "change_detection_count": change_detection_count,

        "manual_alert_events": session["manual_alert_events"],
        "manual_alert_count": manual_alert_count,

        "baseline_at_start": session["baseline"],
        "manual_limits_at_start": session["limits"],

        "final_baseline": session["final_baseline"],
        "final_manual_limits": session["final_limits"],

        "accelerometer_raw": acc,
        "gyroscope_raw": gyro
    }


# ----------------------------------
# UDP SENSOR RECEIVER
# ----------------------------------

def receive_sensor_data():

    udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)

    udp.bind(("0.0.0.0", 5005))

    print("========================================")
    print("SENSAGRAM UDP RECEIVER STARTED")
    print("Listening on port 5005")
    print("========================================")

    while True:

        try:

            message, address = udp.recvfrom(65535)

            decoded_message = message.decode("utf-8")
            print("PACKET RECEIVED:", decoded_message)

            data = json.loads(decoded_message)

            sensor_type = data.get("type")
            values = data.get("values")
            timestamp = data.get("timestamp")

            if not isinstance(values, list) or len(values) < 3:
                continue

            if timestamp is None:
                continue

            reading = {
                "x": float(values[0]),
                "y": float(values[1]),
                "z": float(values[2]),
                "timestamp": int(timestamp)
            }

            with data_lock:

                if sensor_type == "android.sensor.accelerometer":

                    latest_data["accelerometer"] = reading
                    acc_history.append(reading)

                elif sensor_type == "android.sensor.gyroscope":

                    latest_data["gyroscope"] = reading

                else:
                    continue

                latest_data["last_update"] = time.time()

                if monitoring_session is not None:

                    if monitoring_session["started_at"] is None:
                        monitoring_session["started_at"] = time.time()

                    if sensor_type == "android.sensor.accelerometer":
                        monitoring_session["accelerometer"].append(
                            reading.copy()
                        )

                    elif sensor_type == "android.sensor.gyroscope":
                        monitoring_session["gyroscope"].append(
                            reading.copy()
                        )

        except Exception as error:

            print("Sensor error:", error)


# ----------------------------------
# BASELINE COMPARISON
# ----------------------------------

def compare_with_baseline(metrics):

    with data_lock:
        current_baseline = dict(baseline) if baseline else None

    if current_baseline is None:

        return {
            "status": "BASELINE_REQUIRED",
            "vibration_change_percent": 30.0,
            "frequency_change_percent": None
        }

    vibration_base = current_baseline["vibration_level"]
    frequency_base = current_baseline["frequency_hz"]

    vibration_change = 0.0
    frequency_change = 0.0

    if vibration_base > 0.000001:

        vibration_change = (
            abs(metrics["vibration_level"] - vibration_base)
            / vibration_base
        ) * 100

    if frequency_base > 0:

        frequency_change = (
            abs(metrics["frequency_hz"] - frequency_base)
            / frequency_base
        ) * 100

    changed = (
        vibration_change >= VIBRATION_CHANGE_PERCENT
        or frequency_change >= FREQUENCY_CHANGE_PERCENT
    )

    return {
        "status": "CHANGE_DETECTED" if changed else "NORMAL",
        "vibration_change_percent": round(vibration_change, 2),
        "frequency_change_percent": round(frequency_change, 2)
    }


# ----------------------------------
# MANUAL ALERT COMPARISON
# ----------------------------------

def check_manual_limits(metrics):

    with data_lock:
        limits = copy_limits()

    alerts = []

    vibration = metrics["vibration_level"]
    frequency = metrics["frequency_hz"]

    vibration_limit = limits["vibration"]
    frequency_limit = limits["frequency"]

    if vibration_limit["enabled"]:

        if vibration < vibration_limit["min"]:
            alerts.append("VIBRATION_BELOW_RANGE")

        elif vibration > vibration_limit["max"]:
            alerts.append("VIBRATION_ABOVE_RANGE")

    if frequency_limit["enabled"]:

        if frequency < frequency_limit["min"]:
            alerts.append("FREQUENCY_BELOW_RANGE")

        elif frequency > frequency_limit["max"]:
            alerts.append("FREQUENCY_ABOVE_RANGE")

    if alerts:
        status = "ALERT"

    elif vibration_limit["enabled"] or frequency_limit["enabled"]:
        status = "NORMAL"

    else:
        status = "LIMITS_REQUIRED"

    return {
        "status": status,
        "alerts": alerts,
        "limits": limits
    }


# ----------------------------------
# LIVE DATA API
# Supports /data and /api/data
# ----------------------------------

@app.route("/data", methods=["GET"])
@app.route("/api/data", methods=["GET"])
def get_data():

    with data_lock:

        fresh = (
            latest_data["last_update"] is not None
            and time.time() - latest_data["last_update"] <= 5
        )

        current_data = dict(latest_data)
        history = list(acc_history)[-128:]

        current_baseline = dict(baseline) if baseline else None
        current_limits = copy_limits()

    if not fresh:

        return jsonify({
            "connected": False,
            "data": None,
            "history": [],
            "metrics": None,
            "baseline": current_baseline,

            "monitoring": {
                "status": "SENSOR_DISCONNECTED"
            },

            "manual_alert": {
                "status": "SENSOR_DISCONNECTED",
                "alerts": [],
                "limits": current_limits
            }
        })

    metrics = calculate_metrics(history)

    if metrics is None:

        monitoring = {
            "status": "COLLECTING_DATA",
            "vibration_change_percent": None,
            "frequency_change_percent": None
        }

        manual_alert = {
            "status": "COLLECTING_DATA",
            "alerts": [],
            "limits": current_limits
        }

    else:

        monitoring = compare_with_baseline(metrics)
        manual_alert = check_manual_limits(metrics)

    global last_session_sample_timestamp

    with data_lock:

        if monitoring_session is not None and history:

            newest = history[-1]["timestamp"]

            if newest != last_session_sample_timestamp:

                last_session_sample_timestamp = newest

                if metrics is not None:

                    monitoring_session["metrics_history"].append({
                        "timestamp": newest,
                        "vibration_variation": metrics.get("vibration_level"),
                        "dominant_frequency_hz": metrics.get("frequency_hz"),
                        "sample_rate_hz": metrics.get("sample_rate_hz")
                    })

                if monitoring.get("status") == "CHANGE_DETECTED":

                    monitoring_session["change_events"].append({
                        "timestamp": time.time(),
                        "vibration_change_percent": monitoring.get(
                            "vibration_change_percent"
                        ),
                        "frequency_change_percent": monitoring.get(
                            "frequency_change_percent"
                        )
                    })

                if manual_alert.get("alerts"):

                    monitoring_session["manual_alert_events"].append({
                        "timestamp": time.time(),
                        "alerts": list(manual_alert["alerts"])
                    })

    return jsonify({
        "connected": True,
        "data": current_data,
        "history": history,
        "metrics": metrics,
        "baseline": current_baseline,
        "monitoring": monitoring,
        "manual_alert": manual_alert
    })


# ----------------------------------
# BASELINE API
# ----------------------------------

@app.route("/baseline", methods=["POST"])
@app.route("/api/baseline", methods=["POST"])
def set_baseline():

    global baseline

    with data_lock:

        fresh = (
            latest_data["last_update"] is not None
            and time.time() - latest_data["last_update"] <= 2
        )

        history = list(acc_history)

    if not fresh:

        return jsonify({
            "success": False,
            "message": "Sensor disconnected. Connect phone first."
        }), 400

    metrics = calculate_metrics(history)

    if metrics is None:

        return jsonify({
            "success": False,
            "message": "Waiting for enough sensor samples."
        }), 400

    new_baseline = {
        "vibration_level": metrics["vibration_level"],
        "frequency_hz": metrics["frequency_hz"],
        "created_at": time.time()
    }

    with data_lock:
        baseline = new_baseline

    return jsonify({
        "success": True,
        "message": "Baseline saved successfully",
        "baseline": new_baseline
    })


@app.route("/baseline", methods=["DELETE"])
@app.route("/api/baseline", methods=["DELETE"])
def clear_baseline():

    global baseline

    with data_lock:
        baseline = None

    return jsonify({
        "success": True,
        "message": "Baseline cleared"
    })


# ----------------------------------
# MANUAL LIMITS API
# ----------------------------------

@app.route("/limits", methods=["GET", "POST"])
@app.route("/api/limits", methods=["GET", "POST"])
def manage_limits():

    global alert_limits

    if request.method == "GET":

        with data_lock:
            current_limits = copy_limits()

        return jsonify({
            "success": True,
            "limits": current_limits
        })

    body = request.get_json(silent=True)

    if not isinstance(body, dict):

        return jsonify({
            "success": False,
            "message": "Invalid JSON data"
        }), 400

    try:

        new_limits = {}

        for name in ["vibration", "frequency"]:

            item = body.get(name)

            if not isinstance(item, dict):
                raise ValueError(f"Missing {name} settings")

            enabled = item.get("enabled", False)

            minimum = item.get("min")
            maximum = item.get("max")

            if not isinstance(enabled, bool):
                raise ValueError("Enabled must be true or false")

            if enabled:

                if minimum is None or maximum is None:
                    raise ValueError(
                        f"{name}: enter minimum and maximum"
                    )

                minimum = float(minimum)
                maximum = float(maximum)

                if not np.isfinite(minimum) or not np.isfinite(maximum):
                    raise ValueError("Limits must be finite numbers")

                if minimum < 0 or maximum <= minimum:
                    raise ValueError(
                        f"{name}: maximum must be greater than minimum"
                    )

            else:

                minimum = None
                maximum = None

            new_limits[name] = {
                "enabled": enabled,
                "min": minimum,
                "max": maximum
            }

    except (TypeError, ValueError) as error:

        return jsonify({
            "success": False,
            "message": str(error)
        }), 400

    with data_lock:
        alert_limits = new_limits

    return jsonify({
        "success": True,
        "message": "Manual alert limits saved successfully",
        "limits": new_limits
    })


# ----------------------------------
# SESSION START API
# ----------------------------------

@app.route("/session/start", methods=["POST"])
@app.route("/api/session/start", methods=["POST"])
def start_session():

    global monitoring_session
    global completed_session
    global last_session_sample_timestamp

    with data_lock:

        if monitoring_session is not None:

            return jsonify({
                "success": False,
                "message": "A session is already running."
            }), 409

        monitoring_session = {
            "started_at": time.time(),
            "accelerometer": [],
            "gyroscope": [],
            "change_events": [],
            "manual_alert_events": [],
            "metrics_history": [],
            "baseline": dict(baseline) if baseline else None,
            "limits": copy_limits(),
            "final_baseline": None,
            "final_limits": None
        }

        last_session_sample_timestamp = None
        completed_session = None

    return jsonify({
        "success": True,
        "message": "Session recording started."
    })


# ----------------------------------
# SESSION STOP API
# ----------------------------------

@app.route("/session/stop", methods=["POST"])
@app.route("/api/session/stop", methods=["POST"])
def stop_session():

    global monitoring_session
    global completed_session

    with data_lock:

        if monitoring_session is None:

            return jsonify({
                "success": False,
                "message": "No active session."
            }), 400

        monitoring_session["stopped_at"] = time.time()

        monitoring_session["final_baseline"] = (
            dict(baseline) if baseline else None
        )

        monitoring_session["final_limits"] = copy_limits()

        stopped = monitoring_session
        monitoring_session = None

    completed_session = create_session_report(stopped)

    return jsonify({
        "success": True,
        "report": completed_session
    })


# ----------------------------------
# SESSION REPORT API
# ----------------------------------

@app.route("/session/report", methods=["GET"])
@app.route("/api/session/report", methods=["GET"])
def get_session_report():

    with data_lock:
        report = completed_session

    if report is None:

        return jsonify({
            "success": False,
            "message": "No completed session report."
        }), 404

    return jsonify({
        "success": True,
        "report": report
    })


# ----------------------------------
# SESSION STATUS API
# ----------------------------------

@app.route("/session/status", methods=["GET"])
@app.route("/api/session/status", methods=["GET"])
def get_session_status():

    with data_lock:

        active = monitoring_session is not None

        counts = None

        if active:

            counts = {
                "accelerometer": len(
                    monitoring_session["accelerometer"]
                ),
                "gyroscope": len(
                    monitoring_session["gyroscope"]
                )
            }

        report_available = completed_session is not None

    return jsonify({
        "active": active,
        "report_available": report_available,
        "counts": counts
    })


# ----------------------------------
# HOME API
# ----------------------------------

@app.route("/", methods=["GET"])
@app.route("/api", methods=["GET"])
def home():

    return jsonify({
        "success": True,
        "message": "Building Vibration Monitor Backend Running",
        "sensor_port": 5005,
        "api_endpoints": [
            "/api/data",
            "/api/baseline",
            "/api/limits",
            "/api/session/start",
            "/api/session/stop",
            "/api/session/status",
            "/api/session/report"
        ]
    })


# ----------------------------------
# START SERVER
# ----------------------------------

if __name__ == "__main__":

    receiver = threading.Thread(
        target=receive_sensor_data,
        daemon=True
    )

    receiver.start()

    print("========================================")
    print("BUILDING VIBRATION MONITOR")
    print("Flask API: http://0.0.0.0:5000")
    print("Sensagram UDP: 0.0.0.0:5005")
    print("========================================")

    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False,
        use_reloader=False
    )