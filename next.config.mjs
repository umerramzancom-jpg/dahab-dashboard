const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  // A full script-src CSP is intentionally not set (see docs/SECURITY-CHECKLIST.md); these directives are safe without nonces.
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
];
/** @type {import("next").NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  // Old single-project URLs (before ProfitPilot) now live under /p/<project>/... : send bookmarks to the project list.
  async redirects() {
    return ['dashboard', 'products', 'unit-economics', 'breakeven-roas', 'budget-calculator', 'ab-testing-planner', 'campaigns', 'ad-performance', 'orders-returns', 'profitability-reports', 'settings']
      .flatMap((p) => [{ source: `/${p}`, destination: p === 'settings' ? '/account' : '/projects', permanent: false }, { source: `/${p}/:path*`, destination: p === 'settings' ? '/account' : '/projects', permanent: false }]);
  },
  async headers() { return [{ source: '/:path*', headers: securityHeaders }]; },
};
export default nextConfig;
