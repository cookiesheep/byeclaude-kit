import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { rewriteManifest } from '../packages/shield/src/manifest.js'
import { licenseText } from '../packages/shield/src/license.js'
import { headerLines } from '../packages/shield/src/headers.js'
import { checkArtifact } from '../packages/shield/src/artifact.js'

function fixture(filename: string, original: string, run: (dir: string) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bye-pkg-')))
  try {
    const dir = join(root, 'package')
    mkdirSync(dir)
    const result = rewriteManifest(filename, original)
    expect(result.blocked, result.warnings.join(' ')).toBe(false)
    writeFileSync(join(dir, filename), result.text)
    writeFileSync(join(dir, 'LICENSE'), licenseText('Copyright (c) 2026 Synthetic Fixture'))
    run(dir)
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
}
function validate(file: string) {
  const result = checkArtifact(file, true)
  expect(result.errors).toEqual([])
  expect(result).toMatchObject({ valid: true, licenses: 1, manifests: 1, sourceFiles: 1 })
}

// Only our synthesized sources are built here. Shield itself never executes a package build.
it('checks the actual npm tarball and its metadata with a restrictive files list', () => {
  const pkg = { name: 'synthetic-demo', version: '0.0.1', license: 'MIT', files: ['entry.js'] }
  fixture('package.json', JSON.stringify(pkg), dir => {
    const npm = process.env.npm_execpath
    if (!npm) throw Error('Use npm test for the npm artifact test')
    writeFileSync(join(dir, 'entry.js'), [...headerLines('entry.js'), 'export default 1', ''].join('\n'))
    const output = execFileSync(process.execPath,
      [npm, 'pack', '--offline', '--ignore-scripts', '--json', '--no-audit', '--no-fund', '--no-update-notifier', '--cache', join(dir, '..', 'cache')],
      { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 60000 })
    const [artifact] = JSON.parse(output)
    validate(join(dir, artifact.filename))
  })
}, 70000)

if (process.env.VERIFY_CARGO === '1') it('checks normalized Cargo.toml, sources and LICENSE inside an actual crate', () => {
  const manifest = '[package]\nname="demo"\nversion="0.0.1"\nlicense="MIT"\nedition="2021"\n'
  fixture('Cargo.toml', manifest, dir => {
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'lib.rs'), [...headerLines('lib.rs'), 'pub fn sample() {}', ''].join('\n'))
    execFileSync('cargo', ['package', '--allow-dirty', '--offline', '--no-verify', '--quiet'], {
      cwd: dir, windowsHide: true, timeout: 60000, stdio: 'pipe',
      env: { ...process.env, CARGO_HOME: join(dir, '..', 'cache'), CARGO_TARGET_DIR: join(dir, 'target') },
    })
    validate(join(dir, 'target', 'package', 'demo-0.0.1.crate'))
  })
}, 70000)

const py = process.env.PEP639_PYTHON
if (py) it('checks wheel and sdist metadata, source headers, LICENSE and existing license-files', () => {
  const project = '[build-system]\nrequires=["setuptools>=77.0.3"]\nbuild-backend="setuptools.build_meta"\n'
    + '[project]\nname="demo"\nversion="0.0.1"\nlicense="MIT"\nlicense-files=["NOTICE"]\n'
    + '[tool.setuptools]\npy-modules=["demo"]\n'
  fixture('pyproject.toml', project, dir => {
    writeFileSync(join(dir, 'NOTICE'), 'Existing notice\n')
    writeFileSync(join(dir, 'README.md'), 'Generated fixture\n')
    writeFileSync(join(dir, 'demo.py'), [...headerLines('demo.py'), 'number = 1', ''].join('\n'))
    const script = [
      'import sys, tarfile, zipfile',
      'if sys.argv[1]: sys.path.insert(0, sys.argv[1])',
      'from setuptools import build_meta',
      'wheel = build_meta.build_wheel("dist")',
      'sdist = build_meta.build_sdist("dist")',
      'with zipfile.ZipFile("dist/" + wheel) as z: assert any(n.endswith("/licenses/NOTICE") for n in z.namelist())',
      'with tarfile.open("dist/" + sdist) as t: assert any(n.endswith("/NOTICE") for n in t.getnames())',
    ].join('\n')
    // Avoid shadowing the isolated backend's vendored packaging with system site packages.
    const backend = process.env.PEP639_BACKEND_DIR ?? ''
    execFileSync(py, [backend ? '-IBS' : '-IB', '-c', script, backend],
      { cwd: dir, timeout: 60000, windowsHide: true, stdio: 'pipe' })
    const artifacts = readdirSync(join(dir, 'dist')).filter(n => /\.(?:whl|tar\.gz)$/.test(n))
    expect(artifacts.length).toBe(2)
    for (const name of artifacts) validate(join(dir, 'dist', name))
  })
}, 75000)
