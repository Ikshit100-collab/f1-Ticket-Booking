// Silver Arrow — Shared Application Constants & Status Configuration
// Keep this module free of secrets or hardcoded authoritative prices.
window.SA_CONFIG = Object.freeze({
  brandName: 'Silver Arrow',
  platformDisclosure: 'Independent Grand Prix ticket-booking platform. Not an official Formula 1, FIA, or team-operated ticketing service.',
  seatHoldMinutes: 10,
  defaultCurrency: 'USD',
  maxTicketsPerBooking: 8,
  roles: Object.freeze({
    CUSTOMER: 'customer',
    SUPPORT: 'support_agent',
    INVENTORY: 'inventory_manager',
    ADMIN: 'admin',
    SUPER_ADMIN: 'super_admin'
  }),
  bookingStatuses: Object.freeze({
    PENDING:            { label: 'Pending',            tone: 'muted' },
    AWAITING_PAYMENT:   { label: 'Awaiting Payment',   tone: 'warn' },
    PAYMENT_PROCESSING: { label: 'Payment Processing', tone: 'warn' },
    CONFIRMED:          { label: 'Confirmed',          tone: 'ok' },
    PAYMENT_FAILED:     { label: 'Payment Failed',     tone: 'danger' },
    EXPIRED:            { label: 'Expired',            tone: 'muted' },
    CANCELLED:          { label: 'Cancelled',          tone: 'danger' },
    REFUND_PENDING:     { label: 'Refund Pending',     tone: 'warn' },
    PARTIALLY_REFUNDED: { label: 'Partially Refunded', tone: 'warn' },
    REFUNDED:           { label: 'Refunded',           tone: 'muted' }
  }),
  staffRoles: Object.freeze(['support_agent', 'inventory_manager', 'admin', 'super_admin']),
  adminRoles: Object.freeze(['admin', 'super_admin']),
  inventoryRoles: Object.freeze(['inventory_manager', 'admin', 'super_admin'])
});
