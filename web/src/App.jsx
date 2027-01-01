import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";

const API = (
  import.meta.env.VITE_API_URL || "http://127.0.0.1:5000"
).replace(/\/+$/, "");
const POLL_INTERVAL = 200;
const STOP_DELAY = 2000;
const ALERT_COOLDOWN = 3000;
const ALERT_VISIBLE_TIME = 3000;

const DEFAULT_LIMITS = {
  minFrequency: 0,
  maxFrequency: 20,
  minRange: 0,
  maxRange: 20,
};

const number = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const magnitude = (x, y, z) =>
  Math.sqrt(number(x) ** 2 + number(y) ** 2 + number(z) ** 2);

const average = (values) =>
  values.length
    ? values.reduce((sum, value) => sum + number(value), 0) / values.length
    : 0;

const format = (value, digits = 2) => number(value).toFixed(digits);
const timestamp = () => new Date().toISOString();

const formatTime = (value) =>
  value ? new Date(value).toLocaleTimeString() : "--";

const formatDate = (value) =>
  value ? new Date(value).toLocaleString() : "--";

function normalizeSensorPayload(payload) {
  const root = payload?.data || payload?.sensor_data || payload || {};
  const accelerometer =
    root.accelerometer || root.acc || root.acceleration || {};
  const gyroscope = root.gyroscope || root.gyro || {};

  const acc = {
    x: number(accelerometer.x),
    y: number(accelerometer.y),
    z: number(accelerometer.z),
  };

  const gyro = {
    x: number(gyroscope.x),
    y: number(gyroscope.y),
    z: number(gyroscope.z),
  };

  const connected =
    Boolean(payload?.connected) ||
    Boolean(root.connected) ||
    Boolean(accelerometer.connected) ||
    Boolean(gyroscope.connected);

  const lastUpdate =
    root.last_update ||
    root.lastUpdate ||
    payload?.last_update ||
    payload?.lastUpdate ||
    null;

  const packetTimestamp =
    accelerometer.timestamp ||
    gyroscope.timestamp ||
    root.timestamp ||
    lastUpdate ||
    null;

  return {
    connected,
    lastUpdate,
    packetTimestamp,
    acc,
    gyro,
    accMagnitude: magnitude(acc.x, acc.y, acc.z),
    gyroMagnitude: magnitude(gyro.x, gyro.y, gyro.z),
  };
}

function calculateFrequency(samples) {
  if (!samples || samples.length < 8) return 0;

  const values = samples.map((sample) => sample.accMagnitude);
  const mean = average(values);
  const centered = values.map((value) => value - mean);

  let crossings = 0;

  for (let i = 1; i < centered.length; i += 1) {
    if (centered[i - 1] <= 0 && centered[i] > 0) crossings += 1;
  }

  const duration =
    (samples[samples.length - 1].time - samples[0].time) / 1000;

  return duration > 0 ? crossings / duration : 0;
}

function calculateStats(values) {
  if (!values.length) return { min: 0, max: 0, mean: 0, count: 0 };

  return {
    min: Math.min(...values),
    max: Math.max(...values),
    mean: average(values),
    count: values.length,
  };
}

/* =========================================
   ALARM SOUND
========================================= */

function playAlarmSound(audioContextRef) {
  try {
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    if (!AudioContextClass) return;

    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContextClass();
    }

    const context = audioContextRef.current;

    if (context.state === "suspended") {
      context.resume().catch(() => { });
    }

    if (context.state !== "running") return;

    const playBeep = (frequency, startTime, duration) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();

      oscillator.type = "sawtooth";
      oscillator.frequency.setValueAtTime(frequency, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(0.18, startTime + 0.025);
      gain.gain.setValueAtTime(0.18, startTime + duration - 0.04);
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        startTime + duration
      );

      oscillator.connect(gain);
      gain.connect(context.destination);

      oscillator.start(startTime);
      oscillator.stop(startTime + duration);
    };

    const now = context.currentTime;

    playBeep(880, now, 0.22);
    playBeep(660, now + 0.28, 0.22);
    playBeep(880, now + 0.56, 0.30);
  } catch (error) {
    console.warn("Alarm sound unavailable:", error);
  }
}

/* =========================================
   SESSION REPORT
========================================= */

function openReport(samples, alerts, start, end, limits) {
  if (!samples.length) {
    window.alert("No recorded session data available.");
    return false;
  }

  const accStats = calculateStats(samples.map((s) => s.accMagnitude));
  const gyroStats = calculateStats(samples.map((s) => s.gyroMagnitude));
  const frequencyStats = calculateStats(samples.map((s) => s.frequency));

  const duration =
    start && end
      ? Math.max(0, (new Date(end) - new Date(start)) / 1000)
      : 0;

  const escapeHTML = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[char]);

  const readingRows = samples.map((sample, index) => `
    <tr>
      <td>${index + 1}</td>
      <td>${escapeHTML(formatDate(sample.time))}</td>
      <td>${format(sample.acc.x, 3)}</td>
      <td>${format(sample.acc.y, 3)}</td>
      <td>${format(sample.acc.z, 3)}</td>
      <td>${format(sample.accMagnitude, 3)}</td>
      <td>${format(sample.gyro.x, 3)}</td>
      <td>${format(sample.gyro.y, 3)}</td>
      <td>${format(sample.gyro.z, 3)}</td>
      <td>${format(sample.gyroMagnitude, 3)}</td>
      <td>${format(sample.frequency, 3)}</td>
    </tr>
  `).join("");

  const alertRows = alerts.length
    ? alerts.map((alert) => `
        <tr>
          <td>${escapeHTML(formatDate(alert.time))}</td>
          <td>${escapeHTML(alert.type)}</td>
          <td>${escapeHTML(alert.message)}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="3">No alerts recorded.</td></tr>`;

  const reportWindow = window.open("", "_blank");

  if (!reportWindow) {
    window.alert("Please allow pop-ups to generate the report.");
    return false;
  }

  reportWindow.document.write(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>STRATA MONITOR - Session Report</title>
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <style>
        * { box-sizing: border-box; }
        body {
          margin: 0;
          padding: 35px;
          background: #f3f5f8;
          color: #17212e;
          font-family: Arial, sans-serif;
        }
        .report {
          max-width: 1100px;
          margin: auto;
          background: white;
          padding: 40px;
          border-radius: 12px;
        }
        .top {
          border-bottom: 3px solid #c7a65a;
          padding-bottom: 22px;
          margin-bottom: 28px;
        }
        .brand {
          font-size: 27px;
          font-weight: 900;
          letter-spacing: 3px;
        }
        .brand span { color: #c49b42; }
        .subtitle {
          color: #657387;
          font-size: 12px;
          letter-spacing: 2px;
          margin-top: 8px;
        }
        h2 {
          margin-top: 30px;
          padding-bottom: 10px;
          border-bottom: 1px solid #dfe4eb;
          font-size: 17px;
        }
        .grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 12px;
        }
        .metric {
          padding: 17px;
          border: 1px solid #e1e6ed;
          border-radius: 9px;
          background: #fafbfd;
        }
        .metric small {
          display: block;
          color: #6d7a8c;
          margin-bottom: 9px;
        }
        .metric strong { font-size: 21px; }
        .meta {
          color: #657387;
          line-height: 1.9;
          font-size: 13px;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          font-size: 11px;
          margin-top: 14px;
        }
        th {
          background: #101b2a;
          color: white;
          padding: 10px 7px;
          text-align: left;
        }
        td {
          padding: 8px 7px;
          border-bottom: 1px solid #e5e9ef;
        }
        tr:nth-child(even) { background: #f6f8fb; }
        .note {
          margin-top: 30px;
          padding: 15px;
          background: #fff8e8;
          border-left: 4px solid #c49b42;
          color: #725b2b;
          font-size: 12px;
          line-height: 1.6;
        }
        .footer {
          margin-top: 30px;
          padding-top: 15px;
          border-top: 1px solid #e0e5eb;
          color: #8190a1;
          font-size: 11px;
        }
        .actions {
          margin-bottom: 20px;
          text-align: right;
        }
        button {
          background: #101b2a;
          color: white;
          border: none;
          padding: 12px 22px;
          border-radius: 6px;
          cursor: pointer;
        }
        @media print {
          body { padding: 0; background: white; }
          .report { padding: 10px; }
          .actions { display: none; }
          table { font-size: 8px; }
          th, td { padding: 5px 3px; }
        }
        @media (max-width: 700px) {
          body { padding: 10px; }
          .report { padding: 18px; }
          .grid { grid-template-columns: repeat(2, 1fr); }
          .table-wrap { overflow-x: auto; }
        }
      </style>
    </head>
    <body>
      <div class="report">
        <div class="actions">
          <button onclick="window.print()">Print / Save as PDF</button>
        </div>

        <div class="top">
          <div class="brand">STRATA <span>MONITOR</span></div>
          <div class="subtitle">STRUCTURAL VIBRATION MONITORING SYSTEM</div>
          <p class="meta">Technical Sensor Session Report</p>
        </div>

        <h2>Session Overview</h2>
        <div class="meta">
          <b>Session started:</b> ${escapeHTML(formatDate(start))}<br/>
          <b>Session ended:</b> ${escapeHTML(formatDate(end))}<br/>
          <b>Duration:</b> ${format(duration, 1)} seconds<br/>
          <b>Total recorded samples:</b> ${samples.length}<br/>
          <b>Total alerts:</b> ${alerts.length}
        </div>

        <h2>Measurement Summary</h2>
        <div class="grid">
          <div class="metric"><small>Mean acceleration</small><strong>${format(accStats.mean)} m/s²</strong></div>
          <div class="metric"><small>Maximum acceleration</small><strong>${format(accStats.max)} m/s²</strong></div>
          <div class="metric"><small>Minimum acceleration</small><strong>${format(accStats.min)} m/s²</strong></div>
          <div class="metric"><small>Mean gyroscope</small><strong>${format(gyroStats.mean)}</strong></div>
          <div class="metric"><small>Maximum gyroscope</small><strong>${format(gyroStats.max)}</strong></div>
          <div class="metric"><small>Mean estimated frequency</small><strong>${format(frequencyStats.mean)} Hz</strong></div>
        </div>

        <h2>Configured Alert Limits</h2>
        <div class="meta">
          <b>Minimum frequency:</b> ${format(limits.minFrequency)} Hz<br/>
          <b>Maximum frequency:</b> ${format(limits.maxFrequency)} Hz<br/>
          <b>Minimum acceleration:</b> ${format(limits.minRange)} m/s²<br/>
          <b>Maximum acceleration:</b> ${format(limits.maxRange)} m/s²
        </div>

        <h2>Alert History</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Type</th><th>Message</th></tr></thead>
            <tbody>${alertRows}</tbody>
          </table>
        </div>

        <h2>Complete Sensor Readings</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th><th>Time</th>
                <th>Acc X</th><th>Acc Y</th><th>Acc Z</th><th>Acc Mag</th>
                <th>Gyro X</th><th>Gyro Y</th><th>Gyro Z</th>
                <th>Gyro Mag</th><th>Freq</th>
              </tr>
            </thead>
            <tbody>${readingRows}</tbody>
          </table>
        </div>

        <div class="note">
          <b>Technical note:</b> Frequency values are estimated from recorded
          acceleration samples. This report is intended for monitoring and
          educational analysis. It is not a certified structural safety
          assessment or engineering inspection.
        </div>

        <div class="footer">
          STRATA MONITOR · Structural Vibration Monitoring System<br/>
          Generated on ${escapeHTML(formatDate(timestamp()))}
        </div>
      </div>
    </body>
    </html>
  `);

  reportWindow.document.close();
  return true;
}

/* =========================================
   BUILDING VISUAL
========================================= */

function BuildingScene({ alert, connected, vibration }) {
  const intensity = Math.min(1, Math.max(0, vibration / 20));

  return (
    <div className={`building-visual ${alert ? "building-danger" : ""}`}>
      <div className="building-visual-top">
        <div>
          <span className="eyebrow">STRUCTURAL MODEL</span>
          <h3>Building Integrity</h3>
        </div>
        <span className={`model-status ${connected ? "online" : ""}`}>
          <i /> {connected ? "LIVE MONITORING" : "STANDBY"}
        </span>
      </div>

      <div className="building-stage">
        <div className="stage-grid" />
        <div className="stage-glow" />

        <svg className="building-svg" viewBox="0 0 620 390" role="img" aria-label="Structural building model">
          <defs>
            <linearGradient id="steelFront" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#e4c77d" />
              <stop offset="48%" stopColor="#a8843b" />
              <stop offset="100%" stopColor="#51401e" />
            </linearGradient>
            <linearGradient id="steelSide" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#1c3445" />
              <stop offset="100%" stopColor="#07131e" />
            </linearGradient>
            <filter id="blueGlow">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <path d="M115 315 L340 365 L515 300 L290 252 Z" fill="#091522" stroke="#39718c" strokeWidth="2" />
          <path d="M115 315 L115 330 L340 382 L340 365 Z" fill="#111e2a" stroke="#715d34" />
          <path d="M340 365 L515 300 L515 315 L340 382 Z" fill="#0b1722" stroke="#715d34" />
          <path d="M340 100 L480 145 L480 300 L340 260 Z" fill="url(#steelSide)" stroke="#b28e4c" strokeWidth="2" />

          {Array.from({ length: 6 }, (_, i) => (
            <path key={i} d={`M340 ${115 + i * 26} L480 ${160 + i * 23}`} stroke="#c7a45a" strokeWidth="2" />
          ))}

          <path d="M180 65 L340 100 L340 260 L180 220 Z" fill="#0a1b29" stroke="url(#steelFront)" strokeWidth="4" />

          {[180, 220, 260, 300, 340].map((x, i) => (
            <line key={i} x1={x} y1={65 + (x - 180) * 0.22} x2={x} y2={220 + (x - 180) * 0.25} stroke="url(#steelFront)" strokeWidth="3" />
          ))}

          {Array.from({ length: 7 }, (_, i) => (
            <path key={i} d={`M180 ${65 + i * 25} L340 ${100 + i * 26.6}`} stroke="#d6b66c" strokeWidth="3" />
          ))}

          <g filter="url(#blueGlow)">
            {[[180, 65], [260, 83], [340, 100], [180, 165], [260, 183], [340, 205], [220, 220], [340, 260]].map(([x, y], i) => (
              <g key={i} className="sensor-node">
                <circle cx={x} cy={y} r="8" fill="#19baff" opacity=".16" />
                <circle cx={x} cy={y} r="3.5" fill="#56d9ff" stroke="#d2f7ff" />
              </g>
            ))}
          </g>

          <path d="M180 65 L290 25 L340 100" fill="#b9944e" fillOpacity=".12" stroke="#e5c77e" strokeWidth="2" />
          <path d="M100 280 Q130 265 150 280 T200 280 T250 280" fill="none" stroke="#28caff" strokeWidth={1 + intensity * 2} opacity={connected ? 0.85 : 0.2} />
        </svg>

        <div className="building-floating-label label-top">
          <span className="label-dot blue" /> SENSOR ARRAY 01
        </div>
        <div className="building-floating-label label-bottom">
          <span className="label-dot gold" /> STRUCTURAL FRAME
        </div>
      </div>

      <div className="building-visual-footer">
        <div>
          <span className="eyebrow">VIBRATION LEVEL</span>
          <strong>{format(vibration)} <small>m/s²</small></strong>
        </div>
        <div className="visual-level">
          <div className="visual-level-track">
            <span style={{ width: `${intensity * 100}%` }} />
          </div>
          <small>{connected ? "Live sensor response" : "Waiting for sensor data"}</small>
        </div>
      </div>
    </div>
  );
}

function MetricCard({ label, value, unit, icon, detail, accent = "blue" }) {
  return (
    <div className={`metric-card metric-${accent}`}>
      <div className="metric-card-top">
        <span className="metric-icon">{icon}</span>
        <span className="metric-live-dot" />
      </div>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}<span>{unit}</span></div>
      <div className="metric-detail">{detail}</div>
    </div>
  );
}

function LineChart({ title, subtitle, values, color = "blue", unit = "" }) {
  const chartWidth = 600;
  const chartHeight = 170;
  const padding = 12;

  const points = useMemo(() => {
    if (!values.length) return "";

    const visible = values.slice(-70);
    const min = Math.min(...visible);
    const max = Math.max(...visible);
    const range = max - min || 1;

    return visible.map((value, index) => {
      const x = padding + (index / Math.max(visible.length - 1, 1)) * (chartWidth - padding * 2);
      const y = chartHeight - padding - ((value - min) / range) * (chartHeight - padding * 2);
      return `${x},${y}`;
    }).join(" ");
  }, [values]);

  const latest = values.length ? values[values.length - 1] : 0;

  return (
    <div className={`chart-card chart-${color}`}>
      <div className="chart-header">
        <div><h3>{title}</h3><p>{subtitle}</p></div>
        <div className="chart-current"><strong>{format(latest)}</strong><span>{unit}</span></div>
      </div>

      <div className="chart-area">
        <div className="chart-grid-lines"><span /><span /><span /><span /></div>

        {values.length > 1 ? (
          <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} preserveAspectRatio="none" className="live-chart-svg">
            <defs>
              <linearGradient id={`chart-gradient-${color}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color === "gold" ? "#e7c16c" : "#27bfff"} stopOpacity=".3" />
                <stop offset="100%" stopColor={color === "gold" ? "#e7c16c" : "#27bfff"} stopOpacity="0" />
              </linearGradient>
            </defs>
            <polyline points={`${padding},${chartHeight - padding} ${points} ${chartWidth - padding},${chartHeight - padding}`} fill={`url(#chart-gradient-${color})`} stroke="none" />
            <polyline points={points} fill="none" stroke={color === "gold" ? "#e6c16c" : "#27bfff"} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" className="chart-line" />
          </svg>
        ) : (
          <div className="chart-empty">
            <span className="chart-empty-icon">〰</span>
            <p>Waiting for sensor readings...</p>
          </div>
        )}
      </div>

      <div className="chart-footer">
        <span>LIVE DATA STREAM</span>
        <span>{values.length} samples</span>
      </div>
    </div>
  );
}

function Histogram({ values }) {
  const bins = useMemo(() => {
    if (!values.length) return Array(10).fill(0);

    const max = Math.max(...values, 1);
    const result = Array(10).fill(0);

    values.forEach((value) => {
      result[Math.min(9, Math.floor((value / max) * 10))] += 1;
    });

    return result;
  }, [values]);

  const highest = Math.max(...bins, 1);

  return (
    <div className="histogram-card">
      <div className="section-heading">
        <div>
          <span className="eyebrow">DATA DISTRIBUTION</span>
          <h3>Vibration Analysis</h3>
        </div>
        <span className="analysis-tag">LIVE ANALYSIS</span>
      </div>

      <div className="histogram-bars">
        {bins.map((value, index) => (
          <div className="histogram-column" key={index}>
            <div className="histogram-bar-wrap">
              <span className="histogram-bar" style={{ height: `${(value / highest) * 100}%`, minHeight: value ? "4px" : "0" }} />
            </div>
            <small>{index + 1}</small>
          </div>
        ))}
      </div>

      <div className="histogram-legend">
        <span>LOW INTENSITY</span>
        <span>HIGH INTENSITY</span>
      </div>
    </div>
  );
}

function SectionHeading({ eyebrow, title, description, action }) {
  return (
    <div className="section-heading">
      <div>
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h3>{title}</h3>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}

/* =========================================
   MAIN APP
========================================= */

export default function App() {
  const [sensor, setSensor] = useState(null);
  const [connected, setConnected] = useState(false);

  const [samples, setSamples] = useState([]);
  const samplesRef = useRef([]);

  const [completedSamples, setCompletedSamples] = useState([]);
  const [completedAlerts, setCompletedAlerts] = useState([]);
  const [completedSessionStart, setCompletedSessionStart] = useState(null);
  const [completedSessionEnd, setCompletedSessionEnd] = useState(null);

  const [alerts, setAlerts] = useState([]);
  const [limits, setLimits] = useState(DEFAULT_LIMITS);
  const [draftLimits, setDraftLimits] = useState(DEFAULT_LIMITS);
  const [limitsApplied, setLimitsApplied] = useState(true);

  const [sessionActive, setSessionActive] = useState(false);
  const [sessionStart, setSessionStart] = useState(null);
  const [sessionEnd, setSessionEnd] = useState(null);

  const [alertActive, setAlertActive] = useState(false);
  const [error, setError] = useState("");
  const [lastSeen, setLastSeen] = useState(null);

  const lastPacketRef = useRef(null);
  const lastPacketTimeRef = useRef(0);
  const sessionActiveRef = useRef(false);
  const lastAlertTimeRef = useRef(0);

  const audioContextRef = useRef(null);
  const alertHoldUntilRef = useRef(0);
  const alertTimeoutRef = useRef(null);
  const reportPendingResetRef = useRef(false);

  const updateSession = useCallback((active) => {
    sessionActiveRef.current = active;
    setSessionActive(active);
  }, []);

  /* Unlock browser audio after the first user interaction. */
  useEffect(() => {
    const unlockAudio = () => {
      try {
        const AudioContextClass =
          window.AudioContext || window.webkitAudioContext;

        if (!AudioContextClass) return;

        if (!audioContextRef.current) {
          audioContextRef.current = new AudioContextClass();
        }

        if (audioContextRef.current.state === "suspended") {
          audioContextRef.current.resume().catch(() => { });
        }
      } catch (error) {
        console.warn("Audio could not be enabled:", error);
      }
    };

    document.addEventListener("pointerdown", unlockAudio);
    document.addEventListener("keydown", unlockAudio);

    return () => {
      document.removeEventListener("pointerdown", unlockAudio);
      document.removeEventListener("keydown", unlockAudio);
    };
  }, []);

  /* Reset dashboard when returning from report tab. */
  const resetDashboardAfterReport = useCallback(() => {
    if (!reportPendingResetRef.current) return;

    reportPendingResetRef.current = false;

    samplesRef.current = [];
    setSamples([]);
    setAlerts([]);
    setAlertActive(false);
    setSensor(null);
    setLastSeen(null);
    setConnected(false);
    setSessionStart(null);
    setSessionEnd(null);
    updateSession(false);

    alertHoldUntilRef.current = 0;

    if (alertTimeoutRef.current) {
      clearTimeout(alertTimeoutRef.current);
      alertTimeoutRef.current = null;
    }
  }, [updateSession]);

  useEffect(() => {
    const handleReturn = () => {
      if (document.visibilityState === "visible") {
        resetDashboardAfterReport();
      }
    };

    window.addEventListener("focus", handleReturn);
    document.addEventListener("visibilitychange", handleReturn);

    return () => {
      window.removeEventListener("focus", handleReturn);
      document.removeEventListener("visibilitychange", handleReturn);
    };
  }, [resetDashboardAfterReport]);

  const updateLimit = (key, value) => {
    setDraftLimits((previous) => ({
      ...previous,
      [key]: value,
    }));
    setLimitsApplied(false);
  };

  const applyLimits = () => {
    const next = {
      minFrequency: number(draftLimits.minFrequency),
      maxFrequency: number(draftLimits.maxFrequency),
      minRange: number(draftLimits.minRange),
      maxRange: number(draftLimits.maxRange),
    };

    if (
      next.minFrequency > next.maxFrequency ||
      next.minRange > next.maxRange
    ) {
      window.alert("Minimum value cannot be greater than maximum value.");
      return;
    }

    if (Object.values(next).some((value) => value < 0)) {
      window.alert("Please enter values greater than or equal to zero.");
      return;
    }

    setLimits(next);
    setDraftLimits(next);
    setLimitsApplied(true);
  };

  /* =========================================
     ALERT HANDLING WITH 3-SECOND HOLD + SOUND
  ========================================= */

  const addAlert = useCallback((type, message) => {
    const now = Date.now();

    if (now - lastAlertTimeRef.current < ALERT_COOLDOWN) return;

    lastAlertTimeRef.current = now;

    const event = {
      id: `${now}-${Math.random()}`,
      time: new Date().toISOString(),
      type,
      message,
    };

    setAlerts((previous) => [...previous, event]);

    // Show alert immediately.
    setAlertActive(true);

    // Keep the alert visible for at least 3 seconds.
    const holdUntil = now + ALERT_VISIBLE_TIME;
    alertHoldUntilRef.current = holdUntil;

    if (alertTimeoutRef.current) {
      clearTimeout(alertTimeoutRef.current);
    }

    // Play alarm beep.
    playAlarmSound(audioContextRef);

    alertTimeoutRef.current = setTimeout(() => {
      if (Date.now() >= alertHoldUntilRef.current) {
        setAlertActive(false);
      }
    }, ALERT_VISIBLE_TIME);
  }, []);

  const checkAlerts = useCallback((nextSamples, currentSample) => {
    if (nextSamples.length < 8) return;

    const frequency = calculateFrequency(nextSamples.slice(-70));
    const acceleration = currentSample.accMagnitude;

    let type = "";
    let message = "";

    if (acceleration > limits.maxRange) {
      type = "HIGH ACCELERATION";
      message = `Acceleration ${format(acceleration)} m/s² exceeded the maximum limit of ${format(limits.maxRange)} m/s².`;
    } else if (acceleration < limits.minRange) {
      type = "LOW ACCELERATION";
      message = `Acceleration ${format(acceleration)} m/s² is below the minimum limit of ${format(limits.minRange)} m/s².`;
    } else if (frequency > limits.maxFrequency) {
      type = "HIGH FREQUENCY";
      message = `Estimated frequency ${format(frequency)} Hz exceeded the maximum limit of ${format(limits.maxFrequency)} Hz.`;
    } else if (frequency < limits.minFrequency) {
      type = "LOW FREQUENCY";
      message = `Estimated frequency ${format(frequency)} Hz is below the minimum limit of ${format(limits.minFrequency)} Hz.`;
    }

    if (type) {
      addAlert(type, message);
    } else {
      // Normal readings cannot hide an alert before its 3-second hold ends.
      if (Date.now() >= alertHoldUntilRef.current) {
        setAlertActive(false);
      }
    }
  }, [limits, addAlert]);

  const finishSession = useCallback(() => {
    if (!sessionActiveRef.current) return;

    const end = new Date().toISOString();

    setCompletedSamples([...samplesRef.current]);
    setCompletedAlerts([...alerts]);
    setCompletedSessionStart(sessionStart);
    setCompletedSessionEnd(end);

    setSessionEnd(end);
    updateSession(false);

    // Clear live data; completed report remains available.
    samplesRef.current = [];
    setSamples([]);
    setAlerts([]);
    setSensor(null);
    setLastSeen(null);
    setAlertActive(false);
  }, [alerts, sessionStart, updateSession]);

  /* =========================================
     SENSOR POLLING
  ========================================= */

  useEffect(() => {
    let mounted = true;

    const pollSensor = async () => {
      try {
        const response = await fetch(`${API}/api/data`, {
          method: "GET",
          cache: "no-store",
        });

        if (!response.ok) {
          throw new Error(`Server returned ${response.status}`);
        }

        const result = await response.json();
        if (!mounted) return;

        const normalized = normalizeSensorPayload(result);
        setError("");

        // Backend time.time() is seconds; Date.now() is milliseconds.
        const updateTime = normalized.lastUpdate
          ? number(normalized.lastUpdate) * 1000
          : 0;

        const age = updateTime
          ? Math.abs(Date.now() - updateTime)
          : Infinity;

        const isFresh = age < 5000;
        const isOnline = normalized.connected && isFresh;

        setConnected(isOnline);

        if (!isOnline) {
          if (
            sessionActiveRef.current &&
            Date.now() - lastPacketTimeRef.current > STOP_DELAY
          ) {
            finishSession();
          }
          return;
        }

        const packetKey = normalized.packetTimestamp
          ? String(normalized.packetTimestamp)
          : `${normalized.acc.x}-${normalized.acc.y}-${normalized.acc.z}-${normalized.gyro.x}-${normalized.gyro.y}-${normalized.gyro.z}`;

        if (packetKey === lastPacketRef.current) {
          if (
            sessionActiveRef.current &&
            Date.now() - lastPacketTimeRef.current > STOP_DELAY
          ) {
            finishSession();
          }
          return;
        }

        lastPacketRef.current = packetKey;
        lastPacketTimeRef.current = Date.now();

        setLastSeen(new Date().toISOString());
        setSensor(normalized);

        if (!sessionActiveRef.current) {
          const start = new Date().toISOString();

          samplesRef.current = [];
          setSamples([]);
          setAlerts([]);

          setCompletedSamples([]);
          setCompletedAlerts([]);
          setCompletedSessionStart(null);
          setCompletedSessionEnd(null);

          setSessionStart(start);
          setSessionEnd(null);
          setAlertActive(false);

          alertHoldUntilRef.current = 0;
          lastAlertTimeRef.current = 0;

          if (alertTimeoutRef.current) {
            clearTimeout(alertTimeoutRef.current);
            alertTimeoutRef.current = null;
          }

          updateSession(true);
        }

        const sample = {
          time: Date.now(),
          acc: normalized.acc,
          gyro: normalized.gyro,
          accMagnitude: normalized.accMagnitude,
          gyroMagnitude: normalized.gyroMagnitude,
          frequency: 0,
        };

        const nextSamples = [...samplesRef.current, sample];
        sample.frequency = calculateFrequency(nextSamples.slice(-70));

        samplesRef.current = nextSamples;
        setSamples(nextSamples);

        checkAlerts(nextSamples, sample);
      } catch (err) {
        if (!mounted) return;

        setError(err.message || "Unable to connect to sensor server.");
        setConnected(false);

        if (
          sessionActiveRef.current &&
          Date.now() - lastPacketTimeRef.current > STOP_DELAY
        ) {
          finishSession();
        }
      }
    };

    pollSensor();
    const interval = setInterval(pollSensor, POLL_INTERVAL);

    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, [checkAlerts, finishSession, updateSession]);

  const latest = samples.length ? samples[samples.length - 1] : null;

  const meanAcceleration = useMemo(
    () => average(samples.map((sample) => sample.accMagnitude)),
    [samples]
  );

  const meanGyroscope = useMemo(
    () => average(samples.map((sample) => sample.gyroMagnitude)),
    [samples]
  );

  const currentFrequency = latest?.frequency || 0;

  const sessionDuration = useMemo(() => {
    if (!sessionActive || !sessionStart) return 0;

    return Math.max(
      0,
      (Date.now() - new Date(sessionStart).getTime()) / 1000
    );
  }, [sessionStart, sessionActive, samples.length]);

  const accelerationSeries = useMemo(
    () => samples.slice(-70).map((sample) => sample.accMagnitude),
    [samples]
  );

  const gyroscopeSeries = useMemo(
    () => samples.slice(-70).map((sample) => sample.gyroMagnitude),
    [samples]
  );

  const frequencySeries = useMemo(
    () => samples.slice(-70).map((sample) => sample.frequency),
    [samples]
  );

  const report = () => {
    const reportData = sessionActive ? [...samples] : [...completedSamples];
    const reportAlerts = sessionActive ? [...alerts] : [...completedAlerts];

    const reportStart = sessionActive
      ? sessionStart
      : completedSessionStart || sessionStart;

    const reportEnd = sessionActive
      ? new Date().toISOString()
      : completedSessionEnd || sessionEnd || new Date().toISOString();

    if (!reportData.length) {
      window.alert("No recorded session data available to generate a report.");
      return;
    }

    const opened = openReport(
      reportData,
      reportAlerts,
      reportStart,
      reportEnd,
      limits
    );

    if (!opened) return;

    setCompletedSamples(reportData);
    setCompletedAlerts(reportAlerts);
    setCompletedSessionStart(reportStart);
    setCompletedSessionEnd(reportEnd);

    // Reset dashboard when the user returns from the report tab.
    reportPendingResetRef.current = true;
  };

  const hasReportData =
    (sessionActive && samples.length > 0) || completedSamples.length > 0;

  return (
    <main className={`dashboard ${alertActive ? "alert-active" : ""}`}>
      <div className="dashboard-background">
        <div className="background-orb orb-gold" />
        <div className="background-orb orb-blue" />
        <div className="background-grid" />
      </div>

      <div className="dashboard-content">
        <header className="topbar">
          <div className="brand-area">
            <div className="brand-mark">
              <span className="brand-mark-inner">S</span>
              <span className="brand-mark-orbit" />
            </div>
            <div className="brand-copy">
              <h1>STRATA<span>MONITOR</span></h1>
              <p>STRUCTURAL INTELLIGENCE SYSTEM</p>
            </div>
          </div>

          <div className="topbar-right">
            <div className="system-time">
              <span className="eyebrow">SYSTEM STATUS</span>
              <strong>{connected ? "OPERATIONAL" : "STANDBY"}</strong>
            </div>
            <div className={`connection-pill ${connected ? "online" : ""}`}>
              <span className="connection-indicator" />
              {connected ? "SENSOR CONNECTED" : "SENSOR OFFLINE"}
            </div>
          </div>
        </header>

        {alertActive && (
          <div className="critical-alert-banner" role="alert" aria-live="assertive">
            <div className="critical-alert-symbol">!</div>
            <div className="critical-alert-copy">
              <strong>STRUCTURAL THRESHOLD ALERT</strong>
              <span>
                {alerts.length
                  ? alerts[alerts.length - 1].message
                  : "An alert condition has been detected."}
              </span>
              <small>WARNING · CHECK SENSOR READINGS</small>
            </div>
          </div>
        )}

        <section className="hero-section">
          <div className="hero-copy">
            <span className="eyebrow">
              <span className="eyebrow-line" />
              ENGINEERING MONITORING PLATFORM
            </span>
            <h2>Structural <span>Vibration</span><br />Intelligence.</h2>
            <p>
              Real-time structural response monitoring, vibration analysis
              and sensor-driven insights in one unified control environment.
            </p>
            <div className="hero-status-row">
              <div className="hero-status-item">
                <span className={`status-pulse ${connected ? "active" : ""}`} />
                <span>{connected ? "LIVE SENSOR FEED" : "AWAITING SENSOR"}</span>
              </div>
              <div className="hero-status-separator" />
              <div className="hero-status-item">
                <span className="hero-blue-dot" />
                <span>200 MS DATA POLLING</span>
              </div>
            </div>
          </div>

          <div className="hero-side-info">
            <div className="hero-side-card">
              <span className="eyebrow">SESSION DURATION</span>
              <strong>{format(sessionDuration, 0)}<small> SEC</small></strong>
              <span className="hero-side-caption">
                {sessionActive ? "ACTIVE SESSION" : "NO ACTIVE SESSION"}
              </span>
            </div>
            <div className="hero-side-card">
              <span className="eyebrow">RECORDED SAMPLES</span>
              <strong>{samples.length.toLocaleString()}</strong>
              <span className="hero-side-caption">CURRENT SESSION</span>
            </div>
          </div>
        </section>

        {error && (
          <div className="error-message">
            <span>!</span>
            <div>
              <strong>Connection issue</strong>
              <p>{error}</p>
            </div>
          </div>
        )}

        <section className="main-visual-grid">
          <BuildingScene
            alert={alertActive}
            connected={connected}
            vibration={latest?.accMagnitude || 0}
          />

          <div className="sensor-overview-panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">SENSOR TELEMETRY</span>
                <h3>Live Measurements</h3>
              </div>
              <span className={`telemetry-indicator ${connected ? "active" : ""}`}>
                <i /> {connected ? "LIVE" : "IDLE"}
              </span>
            </div>

            <div className="sensor-group">
              <div className="sensor-group-heading">
                <span className="sensor-group-icon blue-icon">A</span>
                <div>
                  <strong>Accelerometer</strong>
                  <small>Linear acceleration · m/s²</small>
                </div>
              </div>
              <div className="axis-grid">
                <div className="axis-value"><span>X AXIS</span><strong>{latest ? format(latest.acc.x) : "--"}</strong></div>
                <div className="axis-value"><span>Y AXIS</span><strong>{latest ? format(latest.acc.y) : "--"}</strong></div>
                <div className="axis-value"><span>Z AXIS</span><strong>{latest ? format(latest.acc.z) : "--"}</strong></div>
              </div>
            </div>

            <div className="sensor-group">
              <div className="sensor-group-heading">
                <span className="sensor-group-icon gold-icon">G</span>
                <div>
                  <strong>Gyroscope</strong>
                  <small>Angular velocity · rad/s</small>
                </div>
              </div>
              <div className="axis-grid">
                <div className="axis-value"><span>X AXIS</span><strong>{latest ? format(latest.gyro.x) : "--"}</strong></div>
                <div className="axis-value"><span>Y AXIS</span><strong>{latest ? format(latest.gyro.y) : "--"}</strong></div>
                <div className="axis-value"><span>Z AXIS</span><strong>{latest ? format(latest.gyro.z) : "--"}</strong></div>
              </div>
            </div>

            <div className="sensor-panel-footer">
              <span>LAST SENSOR UPDATE</span>
              <strong>{lastSeen ? formatTime(lastSeen) : "--"}</strong>
            </div>
          </div>
        </section>

        <section className="metrics-section">
          <SectionHeading
            eyebrow="PERFORMANCE OVERVIEW"
            title="System Metrics"
            description="Live sensor-derived measurements and session statistics."
          />
          <div className="metrics-grid">
            <MetricCard
              label="Acceleration Magnitude"
              value={latest ? format(latest.accMagnitude) : "--"}
              unit="m/s²"
              icon="↗"
              detail={latest ? `Session mean: ${format(meanAcceleration)} m/s²` : "Waiting for sensor"}
              accent="blue"
            />
            <MetricCard
              label="Gyroscope Magnitude"
              value={latest ? format(latest.gyroMagnitude) : "--"}
              unit="rad/s"
              icon="⌁"
              detail={latest ? `Session mean: ${format(meanGyroscope)} rad/s` : "Waiting for sensor"}
              accent="gold"
            />
            <MetricCard
              label="Estimated Frequency"
              value={latest ? format(currentFrequency) : "--"}
              unit="Hz"
              icon="∿"
              detail="Calculated from recent acceleration samples"
              accent="blue"
            />
            <MetricCard
              label="Alert Events"
              value={String(alerts.length)}
              unit=""
              icon="!"
              detail={alertActive ? "Attention required" : "No active alert"}
              accent={alertActive ? "red" : "gold"}
            />
          </div>
        </section>

        <section className="charts-section">
          <SectionHeading
            eyebrow="REAL-TIME DATA VISUALIZATION"
            title="Signal Monitoring"
            description="Live sensor response plotted over the latest recorded samples."
          />
          <div className="charts-grid">
            <LineChart
              title="Acceleration Waveform"
              subtitle="Acceleration magnitude"
              values={accelerationSeries}
              color="blue"
              unit="m/s²"
            />
            <LineChart
              title="Gyroscope Waveform"
              subtitle="Angular velocity magnitude"
              values={gyroscopeSeries}
              color="gold"
              unit="rad/s"
            />
            <LineChart
              title="Frequency Response"
              subtitle="Estimated vibration frequency"
              values={frequencySeries}
              color="blue"
              unit="Hz"
            />
            <Histogram values={accelerationSeries} />
          </div>
        </section>

        <section className="control-section">
          <SectionHeading
            eyebrow="MONITORING CONFIGURATION"
            title="Alert Control Center"
            description="Set frequency and acceleration thresholds, then confirm using OK."
          />

          <div className="control-layout">
            <div className="limits-panel">
              <div className="limits-panel-heading">
                <div>
                  <span className="eyebrow">THRESHOLD PARAMETERS</span>
                  <h3>Monitoring Limits</h3>
                </div>
                <span className="configuration-tag">
                  {limitsApplied ? "APPLIED" : "NOT APPLIED"}
                </span>
              </div>

              <div className="limit-grid">
                <label className="limit-field">
                  <span>Minimum Frequency</span>
                  <div className="limit-input-wrap">
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={draftLimits.minFrequency}
                      onChange={(e) => updateLimit("minFrequency", e.target.value)}
                    />
                    <small>Hz</small>
                  </div>
                </label>

                <label className="limit-field">
                  <span>Maximum Frequency</span>
                  <div className="limit-input-wrap">
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={draftLimits.maxFrequency}
                      onChange={(e) => updateLimit("maxFrequency", e.target.value)}
                    />
                    <small>Hz</small>
                  </div>
                </label>

                <label className="limit-field">
                  <span>Minimum Acceleration</span>
                  <div className="limit-input-wrap">
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={draftLimits.minRange}
                      onChange={(e) => updateLimit("minRange", e.target.value)}
                    />
                    <small>m/s²</small>
                  </div>
                </label>

                <label className="limit-field">
                  <span>Maximum Acceleration</span>
                  <div className="limit-input-wrap">
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={draftLimits.maxRange}
                      onChange={(e) => updateLimit("maxRange", e.target.value)}
                    />
                    <small>m/s²</small>
                  </div>
                </label>
              </div>

              <button
                className="operator-button primary"
                onClick={applyLimits}
                disabled={limitsApplied}
                style={{ marginTop: "18px", width: "100%" }}
              >
                <span className="operator-button-icon">✓</span>
                <span>
                  <strong>OK – Apply Limits</strong>
                  <small>Confirm monitoring thresholds</small>
                </span>
                <span className="button-arrow">→</span>
              </button>

              <div className="limits-note">
                <span>i</span>
                Changes are applied only after pressing OK.
              </div>
            </div>

            <div className="operator-panel">
              <span className="eyebrow">OPERATOR ACTIONS</span>
              <h3>Control Console</h3>
              <p>
                Generate a technical report for the current or completed sensor session.
              </p>

              <button
                className="operator-button primary"
                onClick={report}
                disabled={!hasReportData}
              >
                <span className="operator-button-icon">▤</span>
                <span>
                  <strong>Generate Session Report</strong>
                  <small>Preview and save as PDF</small>
                </span>
                <span className="button-arrow">→</span>
              </button>

              <div className="limits-note">
                <span>i</span>
                Report remains available after the phone sensor is switched OFF.
              </div>
            </div>
          </div>
        </section>

        <section className="session-section">
          <div className="session-info-card">
            <div className="session-info-icon">◷</div>
            <div>
              <span className="eyebrow">MONITORING SESSION</span>
              <h3>{sessionActive ? "Session in progress" : "Session standby"}</h3>
              <p>
                {sessionActive
                  ? "Sensor data is being collected and analyzed."
                  : completedSamples.length
                    ? "Previous session is saved. You can generate its report."
                    : "Connect the sensor to begin a new monitoring session."}
              </p>
            </div>
            <span className={`session-state ${sessionActive ? "active" : ""}`}>
              <i />
              {sessionActive ? "RECORDING" : completedSamples.length ? "SAVED" : "STANDBY"}
            </span>
          </div>
        </section>

        <footer className="dashboard-footer">
          <div className="footer-brand">
            <strong>STRATA<span>MONITOR</span></strong>
            <small>STRUCTURAL INTELLIGENCE SYSTEM</small>
          </div>
          <div className="footer-center">ENGINEERED FOR REAL-TIME MONITORING</div>
          <div className="footer-right">
            <span className="footer-dot" />
            SYSTEM {connected ? "ONLINE" : "STANDBY"}
          </div>
        </footer>
      </div>
    </main>
  );
}    