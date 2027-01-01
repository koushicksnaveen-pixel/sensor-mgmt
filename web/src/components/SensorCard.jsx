function formatAxisValue(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num.toFixed(3) : "0.000";
}

function computeMagnitude(reading) {
  const x = Number(reading?.x) || 0;
  const y = Number(reading?.y) || 0;
  const z = Number(reading?.z) || 0;
  return Math.sqrt(x * x + y * y + z * z).toFixed(3);
}

function SensorCard({ title, subtitle, unit, reading }) {
  const axes = [
    { key: "x", label: "X-Axis", className: "axis-x" },
    { key: "y", label: "Y-Axis", className: "axis-y" },
    { key: "z", label: "Z-Axis", className: "axis-z" },
  ];

  return (
    <section className="sensor-card" aria-label={title}>
      <div className="card-header">
        <div className="card-title-wrap">
          <h2 className="card-title">{title}</h2>
          <span className="card-subtitle">{subtitle}</span>
        </div>
        <span className="magnitude-pill">
          |v| = {computeMagnitude(reading)} {unit}
        </span>
      </div>

      <div className="axis-grid">
        {axes.map((axis) => (
          <div key={axis.key} className={`axis-box ${axis.className}`}>
            <span className="axis-label">
              <span>{axis.label}</span>
              <span className="axis-tag">{unit}</span>
            </span>
            <span className="axis-value">{formatAxisValue(reading?.[axis.key])}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export default SensorCard;
