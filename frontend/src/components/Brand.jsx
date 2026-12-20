import { Link } from 'react-router-dom';

export default function Brand() {
  return (
    <Link className="brand" to="/" aria-label="Veyqora home">
      <span className="brand-mark">V</span>
      <span>VEYQORA</span>
    </Link>
  );
}
