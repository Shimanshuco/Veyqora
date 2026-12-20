function formatShortDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function RiskTrendChart({ reports }) {
  const scoredReports = reports
    .filter((report) => report.riskPrediction?.status === 'evaluated')
    .slice(0, 10)
    .reverse();

  if (scoredReports.length === 0) {
    return (
      <p className="muted-message chart-empty">
        No scored reports yet. VEYQORA will plot estimates after a repository has enough labeled CI/check history.
      </p>
    );
  }

  const chart = { width: 680, height: 240, left: 44, right: 18, top: 16, bottom: 40 };
  const plotWidth = chart.width - chart.left - chart.right;
  const plotHeight = chart.height - chart.top - chart.bottom;
  const points = scoredReports.map((report, index) => ({
    x: chart.left + (scoredReports.length === 1 ? plotWidth / 2 : (index / (scoredReports.length - 1)) * plotWidth),
    y: chart.top + plotHeight * (1 - report.riskPrediction.failureScore / 100),
    report,
  }));
  const linePoints = points.map((point) => `${point.x},${point.y}`).join(' ');
  const gradientId = 'risk-trend-fill';

  return (
    <div className="risk-trend">
      <svg
        aria-label="Recent uncalibrated estimates of completed CI/check failure"
        className="risk-trend-svg"
        role="img"
        viewBox={`0 0 ${chart.width} ${chart.height}`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 25, 50, 75, 100].map((tick) => {
          const y = chart.top + plotHeight * (1 - tick / 100);
          return (
            <g key={tick}>
              <line className="risk-trend-gridline" x1={chart.left} x2={chart.width - chart.right} y1={y} y2={y} />
              <text className="risk-trend-label" textAnchor="end" x={chart.left - 8} y={y + 3}>
                {tick}%
              </text>
            </g>
          );
        })}
        {points.length > 1 && (
          <polygon
            fill={`url(#${gradientId})`}
            points={`${points[0].x},${chart.top + plotHeight} ${linePoints} ${points.at(-1).x},${chart.top + plotHeight}`}
          />
        )}
        {points.length > 1 && <polyline className="risk-trend-line" points={linePoints} />}
        {points.map(({ x, y, report }, index) => (
          <g key={report.id}>
            <title>
              {report.commitSha.slice(0, 7)} · {report.riskPrediction.failureScore}% · {formatShortDate(report.analyzedAt)}
            </title>
            <circle className="risk-trend-point" cx={x} cy={y} r="4" />
            {(index === 0 || index === points.length - 1) && (
              <text className="risk-trend-date" textAnchor="middle" x={x} y={chart.height - 12}>
                {formatShortDate(report.analyzedAt)}
              </text>
            )}
          </g>
        ))}
      </svg>
      <p className="chart-caption">Uncalibrated estimates, ordered by analysis date. They are not guaranteed outcomes.</p>
    </div>
  );
}
