import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const itemId = 'bjehghokgbfmceggcbpjgmahgjgpgbia';
const origin = 'https://chromewebstore.googleapis.com';

function required(name) {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Missing GitHub Actions configuration: ${name}`);
    return value;
}

async function request(step, url, options) {
    const response = await fetch(url, {
        ...options,
        redirect: 'error',
        signal: AbortSignal.timeout(60_000)
    });
    if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        const reason = typeof body.error === 'string' ? body.error : body.error?.status;
        // Report provider error codes without logging credentials or response bodies.
        const code = /^[a-zA-Z_]+$/.test(reason ?? '') ? ` (${reason})` : '';
        throw new Error(`${step}: HTTP ${response.status}${code}`);
    }
    return response.json();
}

async function main() {
    const [version, zipPath] = process.argv.slice(2);
    if (!/^\d+(\.\d+){0,3}$/.test(version ?? '') || !zipPath) {
        throw new Error('Usage: node scripts/publish-chrome-store.mjs <version> <zip>');
    }
    const path = `/v2/publishers/${encodeURIComponent(required('CHROME_PUBLISHER_ID'))}/items/${itemId}`;
    const zip = await readFile(zipPath);
    const token = await request('OAuth refresh', 'https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: required('CHROME_CLIENT_ID'),
            client_secret: required('CHROME_CLIENT_SECRET'),
            refresh_token: required('CHROME_REFRESH_TOKEN')
        })
    });
    if (!token.access_token) throw new Error('OAuth did not return an access token');
    const headers = { Authorization: `Bearer ${token.access_token}` };
    const getStatus = () => request('Fetch item status', origin + path + ':fetchStatus', { headers });
    const status = await getStatus();
    for (const revision of [status.publishedItemRevisionStatus, status.submittedItemRevisionStatus]) {
        if (['PUBLISHED', 'PENDING_REVIEW', 'STAGED'].includes(revision?.state)
            && revision.distributionChannels?.some(channel => channel.crxVersion === version)) {
            console.log(`Chrome Web Store already reports ${version}: ${revision.state}`);
            return;
        }
    }
    if (['PENDING_REVIEW', 'STAGED'].includes(status.submittedItemRevisionStatus?.state)
        || status.lastAsyncUploadState === 'IN_PROGRESS') {
        throw new Error('An existing upload or submission is active. Check the Chrome dashboard before retrying.');
    }

    const upload = await request('Upload ZIP', origin + '/upload' + path + ':upload', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/zip' }, body: zip
    });
    let state = upload.uploadState;
    for (let poll = 0; state === 'IN_PROGRESS' && poll < 48; poll++) {
        await sleep(10_000);
        state = (await getStatus()).lastAsyncUploadState;
    }
    if (state !== 'SUCCEEDED' || (upload.crxVersion && upload.crxVersion !== version)) {
        throw new Error(`Upload not confirmed for ${version} (state: ${state}). Check the Chrome dashboard.`);
    }

    const result = await request('Submit for review', origin + path + ':publish', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH' })
    });
    if (!['PENDING_REVIEW', 'PUBLISHED', 'STAGED', 'PUBLISHED_TO_TESTERS'].includes(result.state)) {
        throw new Error(`Submission not confirmed (state: ${result.state}). Check the Chrome dashboard.`);
    }
    console.log(`Chrome Web Store submission for ${version}: ${result.state}`);
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
