export default function RiskScoreGauge({ score, label = 'Estimated CI/check failure likelihood' }) {
  const circumference = 2 * Math.PI * 44;
  const boundedScore = Math.min(100, Math.max(0, score));
  const offset = circumference * (1 - boundedScore / 100);

  return (
    <figure className="score-gauge-figure">
      <svg
        aria-label={`${label}: ${boundedScore}%`}
        className="score-gauge"
        role="img"
        viewBox="0 0 120 120"
      >
        <circle className="score-gauge-track" cx="60" cy="60" r="44" />
        <circle
          className="score-gauge-value"
          cx="60"
          cy="60"
          r="44"
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={offset}
          transform="rotate(-90 60 60)"
        />
        <text className="score-gauge-number" textAnchor="middle" x="60" y="58">
          {boundedScore}%
        </text>
        <text className="score-gauge-caption" textAnchor="middle" x="60" y="75">
          ESTIMATE
        </text>
      </svg>
      <figcaption>{label}</figcaption>
    </figure>
  );
}
