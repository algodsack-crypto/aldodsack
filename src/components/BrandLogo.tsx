type BrandLogoProps = {
  context?: 'shell' | 'auth';
};

export default function BrandLogo({ context = 'shell' }: BrandLogoProps) {
  return <img
    className={`brand-logo brand-logo--${context}`}
    src="/brand/algod-logo.png"
    alt="AlgoD"
    width={600}
    height={570}
    decoding="async"
  />;
}
