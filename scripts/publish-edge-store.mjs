import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const origin = 'https://api.addons.microsoftedge.microsoft.com';

function required(name) {
    const value = process.env[name]?.trim();
    if (!value) throw new Error('Missing GitHub Actions configuration: ' + name);
    return value;
}

async function completeOperation(step, url, headers, contentType, body) {
    // A POST can succeed even if its response is lost. Never replay it automatically.
    const accepted = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { ...headers, 'Content-Type': contentType }, body
    });
    if (accepted.status !== 202) throw new Error(step + ': HTTP ' + accepted.status);

    const location = accepted.headers.get('location') || '';
    const id = location.split('/').pop();
    if (!guid.test(id)) throw new Error(step + ': missing or invalid operation ID');
    console.log(step + ' accepted, operation ' + id);

    // Always build the polling URL on the fixed Microsoft origin.
    for (let attempt = 0; attempt < 60; attempt++) {
        const response = await fetch(url + '/operations/' + id, {
            headers, redirect: 'error', signal: AbortSignal.timeout(30_000)
        });
        if (response.status !== 200 && response.status !== 202) {
            throw new Error(step + ' status: HTTP ' + response.status);
        }
        const result = await response.json();
        if (result.status === 'Succeeded') return;
        if (result.status !== 'InProgress') {
            const code = /^[A-Za-z0-9_]+$/.test(result.errorCode ?? '') ? result.errorCode : 'unknown';
            throw new Error(step + ' did not succeed (code: ' + code + ', operation: ' + id + ')');
        }
        await sleep(10_000);
    }
    throw new Error(step + ' is still pending, operation ' + id);
}

async function main() {
    const [version, zipPath] = process.argv.slice(2);
    if (!/^\d+(\.\d+){0,3}$/.test(version ?? '') || !zipPath) {
        throw new Error('Usage: node scripts/publish-edge-store.mjs <version> <zip>');
    }
    const product = required('EDGE_PRODUCT_ID');
    if (!guid.test(product)) throw new Error('EDGE_PRODUCT_ID must be the Partner Center product GUID');
    const headers = {
        Authorization: 'ApiKey ' + required('EDGE_API_KEY'),
        'X-ClientID': required('EDGE_CLIENT_ID')
    };
    const submissions = origin + '/v1/products/' + product + '/submissions';
    await completeOperation('Upload ZIP', submissions + '/draft/package', headers,
        'application/zip', await readFile(zipPath));
    await completeOperation('Submit for certification', submissions, headers,
        'application/json', JSON.stringify({ notes: 'VidBoost ' + version }));
    console.log('Microsoft Edge Add-ons submission created for ' + version);
}

main().catch(error => {
    console.error(error.message);
    console.error('Check the submission and operation status in Partner Center before retrying.');
    process.exitCode = 1;
});
