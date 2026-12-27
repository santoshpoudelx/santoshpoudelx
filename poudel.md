# poudel.js

Download Santosh Poudel's GitHub portfolio as Markdown, including its images and highlights of his skills and achievements.

## Requirements

- Node.js 18.18 or newer
- npm

## Install and use

```sh
npm install poudel
```
<h1> OR</h1>

```sh
npx poudel@latest -y
```
<h1> OR</h1>

```sh
npx poudel -y
```

<h1> Else </h1>

```sh
npm install-scripts approve poudel
```


## License

MIT

<h1> Publish your own package to npm</h1>
Set a unique package name, version, repository URL, and included files in `package.json`. Sign in to npm, run your tests, and inspect the package contents before publishing:

```sh
npm login
npm test
npm pack --dry-run
npm publish
npm view package-name version dist.tarball
```

Replace `package-name` with the `name` from `package.json`. For later releases, increment the version first, for example:

```sh
npm version patch --no-git-tag-version
```

Use `minor` or `major` instead of `patch` when appropriate. Scoped packages that should be public may require `npm publish --access public`. If npm requires two-factor authentication, enter the one-time code directly in your terminal with `npm publish --otp=<code>`; never share the code.
