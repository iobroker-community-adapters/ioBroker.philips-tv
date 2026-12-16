'use strict';

const path = require('node:path');
const assert = require('node:assert');
const { tests } = require('@iobroker/testing');

/**
 * Sends a message to the instance and resolves with the answer
 *
 * @param {any} harness test harness
 * @param {string} command message command
 * @param {any} message message payload
 * @returns {Promise<any>} answer of the instance
 */
function sendTo(harness, command, message) {
    return new Promise(resolve => harness.sendTo('philips-tv.0', command, message, resolve));
}

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        suite('Test sendTo()', getHarness => {
            let harness;
            before(async function () {
                this.timeout(60_000);
                harness = getHarness();
                await harness.startAdapterAndWait();
            });

            it('rejects a message without data', async () => {
                const answer = await sendTo(harness, 'pairing', 'message');
                assert.ok(answer.error.startsWith('Unknown message payload for "pairing"'), JSON.stringify(answer));
            });

            it('requires pairing before the PIN is submitted', async () => {
                const answer = await sendTo(harness, 'submitPin', { data: '1234' });
                assert.deepStrictEqual(answer, {
                    error: 'You need to request pairing before you can enter the PIN code',
                });
            });

            it('reports an invalid IP address on pairing', async () => {
                const answer = await sendTo(harness, 'pairing', { data: 'no-ip' });
                assert.deepStrictEqual(answer, { error: 'IP is not an IP Address!' });
            });
        });
    },
});
