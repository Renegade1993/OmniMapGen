#!/usr/bin/env node
// moved into src/rulecheck (S956, gap G18): this runs it and passes it on
const m = require('../src/rulecheck/h3lod');
if (require.main === module) m.main();
module.exports = m;
