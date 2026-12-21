import { Link } from 'react-router-dom';

interface BrandProps {
  to?: string;
  className?: string;
  ariaLabel?: string;
}

/** Text-only wordmark for the exchange tool. */
export function Brand({ to = '/', className, ariaLabel = '交换礼物 · 返回首页' }: BrandProps) {
  return (
    <Link to={to} className={`brand${className ? ` ${className}` : ''}`} aria-label={ariaLabel}>
      交换礼物
    </Link>
  );
}
