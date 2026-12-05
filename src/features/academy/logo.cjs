const { readFileSync } = require('node:fs');
const { join } = require('node:path');

module.exports = readFileSync(join(__dirname, 'assets', 'mspixelpulse-mark.png'));
