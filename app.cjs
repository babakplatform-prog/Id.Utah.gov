// HostAfrica cPanel ("Setup Node.js App" / Phusion Passenger) entry point.
// Build first with: npm run build:cpanel
process.env.NODE_ENV = 'production';
require('./server.cjs');
