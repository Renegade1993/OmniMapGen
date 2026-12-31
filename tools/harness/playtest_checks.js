'use strict';
// playtest_checks.js: moved to src/rulecheck (S781), for the generator runs it on every map it makes; the zip holds src alone. This name stays for the tools and tests that ask for it.
module.exports = require('../../src/rulecheck/playtest_checks');
if (require.main === module) process.exit(module.exports.main(process.argv) || 0);
