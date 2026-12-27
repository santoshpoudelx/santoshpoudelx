import { ExistingFileError, downloadRepositoryContent } from '../index.js';

const targetDirectory = process.env.INIT_CWD;

if (!targetDirectory) {
  console.error('poudel postinstall: npm did not provide the installation working directory.');
  process.exitCode = 1;
} else {
  try {
    const { imageCount, readmeDestination } = await downloadRepositoryContent({
      cwd: targetDirectory,
    });
    console.log(
      `Downloaded the latest README and ${imageCount} image file(s) to ${targetDirectory}\nREADME: ${readmeDestination}`,
    );
  } catch (error) {
    if (error instanceof ExistingFileError) {
      console.warn(
        `poudel postinstall: ${error.message} Existing files were left unchanged. After installation, run "npx poudel --force" to replace them.`,
      );
    } else {
      console.error(`poudel postinstall: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
