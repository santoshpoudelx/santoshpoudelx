import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  downloadRepositoryContent,
  HELP_TEXT,
  README_URL,
  runCli,
} from '../index.js';

const IMAGE_PATH = 'imgs/banner.svg';
const IMAGE_CONTENT = Buffer.from('<svg>latest</svg>');
const IMAGE_LISTING_URL =
  'https://api.github.com/repos/santoshpoudelx/santoshpoudelx/contents/imgs?ref=main';

async function withTempDirectory(callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'poudel-test-'));
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function response({
  status = 200,
  content = '# Latest README\n',
  contentType = 'text/plain',
  json = [],
  binary = Buffer.from(content),
} = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Not Found',
    headers: { get: (name) => (name === 'content-type' ? contentType : null) },
    text: async () => content,
    json: async () => json,
    arrayBuffer: async () =>
      binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength),
  };
}

function listing(entries = [{ name: 'banner.svg', path: IMAGE_PATH, type: 'file' }]) {
  return response({
    contentType: 'application/json',
    json: entries,
  });
}

function mockFetch({
  readmeResponse = response(),
  imageResponse = response({ binary: IMAGE_CONTENT }),
  listingResponse = listing(),
} = {}) {
  return async (url, options) => {
    if (url === IMAGE_LISTING_URL) {
      return listingResponse;
    }
    if (url === README_URL) {
      return readmeResponse;
    }
    if (url.endsWith(`/${IMAGE_PATH}`)) {
      return imageResponse;
    }
    throw new Error(`Unexpected request: ${url} (${options.method ?? 'GET'})`);
  };
}

test('downloads the latest README and every listed image with redirects and cache bypass enabled', async () => {
  await withTempDirectory(async (cwd) => {
    const requests = [];
    const resolveMock = mockFetch();
    const fetchImpl = async (url, options) => {
      requests.push({ url, options });
      return resolveMock(url, options);
    };
    const { readmeDestination, imageCount } = await downloadRepositoryContent({
      cwd,
      fetchImpl,
    });

    assert.equal(imageCount, 1);
    assert.equal(requests[0].url, IMAGE_LISTING_URL);
    assert.equal(requests[0].options.redirect, 'follow');
    assert.equal(requests[0].options.cache, 'no-store');
    assert.equal(
      requests[0].options.headers.accept,
      'application/vnd.github+json',
    );
    assert.equal(await readFile(readmeDestination, 'utf8'), '# Latest README\n');
    assert.deepEqual(await readFile(path.join(cwd, IMAGE_PATH)), IMAGE_CONTENT);
  });
});

test('protects the README and images unless --force is provided', async () => {
  await withTempDirectory(async (cwd) => {
    const readmePath = path.join(cwd, 'README.md');
    const imagePath = path.join(cwd, IMAGE_PATH);
    await writeFile(readmePath, 'keep this README\n');

    await assert.rejects(
      downloadRepositoryContent({ cwd, fetchImpl: mockFetch() }),
      /README\.md already exists.*--force/,
    );
    assert.equal(await readFile(readmePath, 'utf8'), 'keep this README\n');

    await unlink(readmePath);
    await mkdir(path.dirname(imagePath), { recursive: true });
    await writeFile(imagePath, 'keep this image');
    await assert.rejects(
      downloadRepositoryContent({ cwd, fetchImpl: mockFetch() }),
      /Image imgs\/banner\.svg already exists.*--force/,
    );
    assert.equal(await readFile(imagePath, 'utf8'), 'keep this image');

    await writeFile(readmePath, 'replace both\n');
    await downloadRepositoryContent({
      cwd,
      force: true,
      fetchImpl: mockFetch({ readmeResponse: response({ content: 'replacement\n' }) }),
    });
    assert.equal(await readFile(readmePath, 'utf8'), 'replacement\n');
    assert.deepEqual(await readFile(imagePath), IMAGE_CONTENT);
  });
});

test('reports missing, unsuccessful, HTML, and empty README responses without writing files', async () => {
  await withTempDirectory(async (cwd) => {
    for (const [result, message] of [
      [response({ status: 404 }), /not found.*404/],
      [response({ status: 503 }), /HTTP 503/],
      [response({ contentType: 'text/html' }), /HTML page/],
      [response({ content: ' \n ' }), /empty README/],
    ]) {
      await assert.rejects(
        downloadRepositoryContent({
          cwd,
          fetchImpl: mockFetch({ readmeResponse: result }),
        }),
        message,
      );
    }
    await assert.rejects(readFile(path.join(cwd, 'README.md')), { code: 'ENOENT' });
    await assert.rejects(readFile(path.join(cwd, IMAGE_PATH)), { code: 'ENOENT' });
  });
});

test('rejects unsafe image paths and empty image responses', async () => {
  await withTempDirectory(async (cwd) => {
    await assert.rejects(
      downloadRepositoryContent({
        cwd,
        fetchImpl: mockFetch({
          listingResponse: listing([
            { name: '..', path: 'imgs/..', type: 'file' },
          ]),
        }),
      }),
      /unsafe image path/,
    );

    await assert.rejects(
      downloadRepositoryContent({
        cwd,
        fetchImpl: mockFetch({ imageResponse: response({ binary: Buffer.alloc(0) }) }),
      }),
      /empty image/,
    );
    await assert.rejects(readFile(path.join(cwd, 'README.md')), { code: 'ENOENT' });
  });
});

test('reports network failures and request timeouts clearly', async () => {
  await withTempDirectory(async (cwd) => {
    await assert.rejects(
      downloadRepositoryContent({
        cwd,
        fetchImpl: async () => {
          throw new TypeError('offline');
        },
      }),
      /Could not download repository content: offline/,
    );

    await assert.rejects(
      downloadRepositoryContent({
        cwd,
        timeoutMs: 5,
        fetchImpl: (_url, { signal }) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      }),
      /timed out after 5 ms/,
    );

    await assert.rejects(
      downloadRepositoryContent({
        cwd,
        timeoutMs: 5,
        fetchImpl: async (_url, { signal }) => {
          const pendingListing = listing();
          const aborted = new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
          pendingListing.json = () => aborted;
          return pendingListing;
        },
      }),
      /timed out after 5 ms/,
    );
  });
});

test('supports help, version, and clear errors for unknown options', async () => {
  const output = { value: '', write(text) { this.value += text; } };
  const errors = { value: '', write(text) { this.value += text; } };
  const packageVersion = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  ).version;

  assert.equal(await runCli(['--help'], { stdout: output, stderr: errors }), 0);
  assert.match(output.value, /Usage: poudel/);
  assert.match(output.value, /imgs\//);
  assert.equal(await runCli(['--version'], { stdout: output, stderr: errors }), 0);
  assert.ok(output.value.endsWith(`${packageVersion}\n`));
  assert.equal(await runCli(['--unexpected'], { stdout: output, stderr: errors }), 1);
  assert.match(errors.value, /Unknown option: --unexpected/);
  assert.ok(errors.value.includes(HELP_TEXT));
});
