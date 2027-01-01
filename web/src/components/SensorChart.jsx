import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
} from "chart.js";
import { Line } from "react-chartjs-2";

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend
);

function SensorChart({ title, unit, samples }) {
  const labels = samples.map((sample) => sample.label);

  const data = {
    labels,
    datasets: [
      {
        label: "X",
        data: samples.map((sample) => sample.x),
        borderColor: "#38bdf8",
        backgroundColor: "rgba(56, 189, 248, 0.15)",
        borderWidth: 2,
        pointRadius: 1.5,
        tension: 0.25,
      },
      {
        label: "Y",
        data: samples.map((sample) => sample.y),
        borderColor: "#34d399",
        backgroundColor: "rgba(52, 211, 153, 0.15)",
        borderWidth: 2,
        pointRadius: 1.5,
        tension: 0.25,
      },
      {
        label: "Z",
        data: samples.map((sample) => sample.z),
        borderColor: "#a78bfa",
        backgroundColor: "rgba(167, 139, 250, 0.15)",
        borderWidth: 2,
        pointRadius: 1.5,
        tension: 0.25,
      },
    ],
  };

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    animation: {
      duration: 0,
    },
    interaction: {
      mode: "index",
      intersect: false,
    },
    plugins: {
      legend: {
        position: "top",
        labels: {
          color: "#cbd5e1",
          usePointStyle: true,
          boxWidth: 8,
          font: {
            size: 12,
          },
        },
      },
      tooltip: {
        backgroundColor: "#0f172a",
        borderColor: "#334155",
        borderWidth: 1,
        titleColor: "#f8fafc",
        bodyColor: "#e2e8f0",
      },
    },
    scales: {
      x: {
        ticks: {
          color: "#64748b",
          maxTicksLimit: 6,
          font: {
            size: 11,
          },
        },
        grid: {
          color: "rgba(51, 65, 85, 0.35)",
        },
      },
      y: {
        ticks: {
          color: "#94a3b8",
          font: {
            size: 11,
          },
        },
        grid: {
          color: "rgba(51, 65, 85, 0.35)",
        },
      },
    },
  };

  return (
    <div className="chart-card">
      <div className="chart-header">
        <h3 className="chart-title">{title}</h3>
        <span className="chart-unit">{unit}</span>
      </div>
      <div className="chart-wrapper">
        <Line data={data} options={options} />
        {samples.length === 0 && (
          <div className="chart-empty-note">
            Waiting for live mobile sensor readings to plot...
          </div>
        )}
      </div>
    </div>
  );
}

export default SensorChart;
