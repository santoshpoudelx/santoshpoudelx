import {
  lstat,
  mkdir,
  open,
  readFile,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

export const README_URL =
  'https://raw.githubusercontent.com/santoshpoudelx/santoshpoudelx/main/README.md';

const REPOSITORY_API_URL =
  'https://api.github.com/repos/santoshpoudelx/santoshpoudelx/contents';
const RAW_REPOSITORY_URL =
  'https://raw.githubusercontent.com/santoshpoudelx/santoshpoudelx/main';
const IMAGE_DIRECTORY = 'imgs';
const README_FILENAME = 'README.md';
const REQUEST_TIMEOUT_MS = 15_000;

export class ExistingFileError extends Error {}

async function ensureDestinationIsWritable(destination, force, label) {
  let existing;

  try {
    existing = await lstat(destination);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return;
    }
    throw error;
  }

  if (existing.isSymbolicLink()) {
    throw new Error(`Refusing to write through a symbolic link: ${destination}`);
  }

  if (!force) {
    throw new ExistingFileError(`${label} already exists. Use --force to overwrite it.`);
  }

  if (!existing.isFile()) {
    throw new Error(`Refusing to replace a non-file path: ${destination}`);
  }
}

async function fetchWithTimeout(fetchImpl, url, timeoutMs, headers, readBody) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      cache: 'no-store',
      headers,
      redirect: 'follow',
      signal: controller.signal,
    });
    return await readBody(response);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`The request timed out after ${timeoutMs} ms.`);
    }
    if (error instanceof TypeError) {
      throw new Error(`Could not download repository content: ${error.message}`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function assertSuccessfulResponse(response, description) {
  if (response.ok) {
    return;
  }

  if (response.status === 404) {
    throw new Error(`${description} was not found (HTTP 404).`);
  }

  throw new Error(
    `GitHub returned HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''} while requesting ${description}.`,
  );
}

function assertNotHtml(response, description) {
  const contentType = response.headers?.get('content-type') ?? '';
  if (contentType.toLowerCase().includes('text/html')) {
    throw new Error(`GitHub returned an HTML page instead of ${description}.`);
  }
}

async function fetchReadme(fetchImpl, timeoutMs) {
  return fetchWithTimeout(fetchImpl, README_URL, timeoutMs, {}, async (response) => {
    assertSuccessfulResponse(response, 'the repository README');
    assertNotHtml(response, 'the README text');

    const content = await response.text();
    if (content.trim().length === 0) {
      throw new Error('GitHub returned an empty README.');
    }

    return content;
  });
}

function encodedRepositoryPath(repositoryPath) {
  return repositoryPath.split('/').map(encodeURIComponent).join('/');
}

async function listImageFiles(fetchImpl, timeoutMs) {
  const files = [];

  async function visit(repositoryPath) {
    const url = `${REPOSITORY_API_URL}/${encodedRepositoryPath(repositoryPath)}?ref=main`;
    const entries = await fetchWithTimeout(
      fetchImpl,
      url,
      timeoutMs,
      { accept: 'application/vnd.github+json' },
      async (response) => {
        assertSuccessfulResponse(response, `the ${IMAGE_DIRECTORY}/ asset listing`);
        assertNotHtml(response, 'the GitHub asset listing');

        try {
          return await response.json();
        } catch {
          throw new Error('GitHub returned an invalid image-directory listing.');
        }
      },
    );

    if (!Array.isArray(entries)) {
      throw new Error('GitHub returned an invalid image-directory listing.');
    }

    for (const entry of entries) {
      if (
        !entry ||
        typeof entry.name !== 'string' ||
        entry.name === '.' ||
        entry.name === '..' ||
        entry.name.includes('/') ||
        entry.name.includes('\\') ||
        entry.path !== `${repositoryPath}/${entry.name}`
      ) {
        throw new Error('GitHub returned an unsafe image path.');
      }

      if (entry.type === 'dir') {
        await visit(entry.path);
      } else if (entry.type === 'file') {
        files.push(entry.path);
      } else {
        throw new Error(`Unsupported entry in the ${IMAGE_DIRECTORY}/ directory.`);
      }
    }
  }

  await visit(IMAGE_DIRECTORY);
  return files;
}

async function fetchImage(fetchImpl, repositoryPath, timeoutMs) {
  const url = `${RAW_REPOSITORY_URL}/${encodedRepositoryPath(repositoryPath)}`;
  return fetchWithTimeout(fetchImpl, url, timeoutMs, {}, async (response) => {
    assertSuccessfulResponse(response, repositoryPath);
    assertNotHtml(response, repositoryPath);

    const content = Buffer.from(await response.arrayBuffer());
    if (content.length === 0) {
      throw new Error(`GitHub returned an empty image: ${repositoryPath}.`);
    }
    return content;
  });
}

async function ensureImageDestinationsAreWritable(cwd, imagePaths, force) {
  const imagesRoot = resolve(cwd, IMAGE_DIRECTORY);

  for (const repositoryPath of imagePaths) {
    const segments = repositoryPath.split('/');
    const destination = resolve(cwd, ...segments);
    if (!destination.startsWith(`${imagesRoot}${sep}`)) {
      throw new Error(`Refusing to write outside ${IMAGE_DIRECTORY}/.`);
    }

    let parent = imagesRoot;
    const rootInfo = await lstatIfExists(parent);
    if (rootInfo && (rootInfo.isSymbolicLink() || !rootInfo.isDirectory())) {
      throw new Error(`Refusing to write through a non-directory path: ${parent}`);
    }

    for (const segment of segments.slice(1, -1)) {
      parent = resolve(parent, segment);
      const parentInfo = await lstatIfExists(parent);
      if (parentInfo && (parentInfo.isSymbolicLink() || !parentInfo.isDirectory())) {
        throw new Error(`Refusing to write through a non-directory path: ${parent}`);
      }
    }

    await ensureDestinationIsWritable(
      destination,
      force,
      `Image ${repositoryPath}`,
    );
  }
}

async function lstatIfExists(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

async function writeFileWithoutOverwrite(destination, content, label) {
  let file;
  try {
    file = await open(destination, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new ExistingFileError(`${label} already exists. Use --force to overwrite it.`);
    }
    throw error;
  }

  try {
    await file.writeFile(content);
  } catch (error) {
    await file.close();
    try {
      await unlink(destination);
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        throw cleanupError;
      }
    }
    throw error;
  }
  await file.close();
}

async function writeReadme(destination, content, force) {
  if (force) {
    await writeFile(destination, content, 'utf8');
    return;
  }
  await writeFileWithoutOverwrite(destination, content, 'README.md');
}

async function writeImages(cwd, imageFiles, force) {
  const createdFiles = [];
  try {
    for (const { path, content } of imageFiles) {
      const destination = resolve(cwd, ...path.split('/'));
      await mkdir(dirname(destination), { recursive: true });
      if (force) {
        await writeFile(destination, content);
      } else {
        await writeFileWithoutOverwrite(destination, content, `Image ${path}`);
        createdFiles.push(destination);
      }
    }
  } catch (error) {
    if (!force) {
      for (const destination of createdFiles) {
        await unlink(destination);
      }
    }
    throw error;
  }
}

export async function downloadRepositoryContent({
  cwd = process.cwd(),
  force = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  const readmeDestination = resolve(cwd, README_FILENAME);
  await ensureDestinationIsWritable(readmeDestination, force, README_FILENAME);

  const imagePaths = await listImageFiles(fetchImpl, timeoutMs);
  await ensureImageDestinationsAreWritable(cwd, imagePaths, force);

  const readme = await fetchReadme(fetchImpl, timeoutMs);
  const images = [];
  for (const imagePath of imagePaths) {
    images.push({
      path: imagePath,
      content: await fetchImage(fetchImpl, imagePath, timeoutMs),
    });
  }

  await writeImages(cwd, images, force);
  try {
    await writeReadme(readmeDestination, readme, force);
  } catch (error) {
    if (!force) {
      for (const { path } of images) {
        await unlink(resolve(cwd, ...path.split('/')));
      }
    }
    throw error;
  }

  return { readmeDestination, imageCount: images.length };
}

function parseArguments(args) {
  const options = { force: false };

  for (const argument of args) {
    if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else if (argument === '--version' || argument === '-v') {
      options.version = true;
    } else if (argument === '--force') {
      options.force = true;
    } else {
      throw new Error(`Unknown option: ${argument}`);
    }
  }

  if (options.help && options.version) {
    throw new Error('Use either --help or --version, not both.');
  }
  if ((options.help || options.version) && options.force) {
    throw new Error('Use --force only when downloading repository files.');
  }

  return options;
}

export const HELP_TEXT = `Usage: poudel [options]

Download the latest README.md and imgs/ assets from the Santosh Poudel GitHub repository
into the current working directory.

Options:
  --force    Overwrite existing README.md and image files
  --help     Show this help message
  --version  Show the package version`;

export async function runCli(
  args = process.argv.slice(2),
  { cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr, fetchImpl } = {},
) {
  let options;
  try {
    options = parseArguments(args);
  } catch (error) {
    stderr.write(`Error: ${error.message}\n\n${HELP_TEXT}\n`);
    return 1;
  }

  if (options.help) {
    stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }

  if (options.version) {
    const packageJson = JSON.parse(
      await readFile(new URL('./package.json', import.meta.url), 'utf8'),
    );
    stdout.write(`${packageJson.version}\n`);
    return 0;
  }

  try {
    const { readmeDestination, imageCount } = await downloadRepositoryContent({
      cwd,
      force: options.force,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    stdout.write(
      `Downloaded the latest README and ${imageCount} image file(s) to ${cwd}\nREADME: ${readmeDestination}\n`,
    );
    return 0;
  } catch (error) {
    stderr.write(`Error: ${error.message}\n`);
    return 1;
  }
}
