import { describe, expect, it } from 'vitest'
import { manifestKind, rewriteManifest } from '../packages/shield/src/manifest.js'

const spdx = 'LicenseRef-MITNC-1.1'
const expected = 'LABEL org.opencontainers.image.licenses="' + spdx + '"'
const npm = 'package.json'
const cargo = 'Cargo.toml'
const py = 'pyproject.toml'
const docker = 'Dockerfile'
function changed(filename: string, original: string, licensePath = 'LICENSE') {
  const result = rewriteManifest(filename, original, { licensePath })
  expect(result.blocked, result.warnings.join(' ')).toBe(false)
  expect(rewriteManifest(filename, result.text, { licensePath })).toMatchObject({ text: result.text, blocked: false })
  return result.text
}
function blocked(filename: string, original: string, licensePath?: string) {
  const result = rewriteManifest(filename, original, { licensePath })
  expect(result.warnings.length).toBeGreaterThan(0)
  expect(result).toMatchObject({ text: original, blocked: true })
}

describe('manifest selection', () => {
  it('recognizes Unix, Windows and suffixed container recipes', () => {
    expect(manifestKind('mini\\package.json')).toBe('npm')
    expect(manifestKind('nested/Cargo.toml')).toBe('cargo')
    expect(manifestKind('nested/pyproject.toml')).toBe('python')
    expect(manifestKind('docker/Dockerfile.release')).toBe('docker')
    expect(manifestKind('docker/test.Containerfile')).toBe('docker')
    expect(manifestKind('package-lock.json')).toBeUndefined()
    expect(manifestKind('Dockerfile.dockerignore')).toBeUndefined()
    expect(manifestKind('services/Dockerfile.prod.dockerignore')).toBeUndefined()
    expect(manifestKind('docs/Dockerfile.md')).toBeUndefined()
    blocked('other', 'untouched')
  })
  it.each(['../LICENSE', 'licenses//main', '/absolute', 'C:\\other', 'file"break', './file', ''])(
    'rejects invalid output path %j', path => blocked(npm, '{}', path))
})

describe('npm license string', () => {
  it('edits a root key only, preserving UTF-8 BOM, CRLF, scripts, escaping and formatting', () => {
    const before = '\ufeff{\r\n\t"name":"demo",\r\n\t"meta":[{"license":"MIT"}],\r\n\t"other":"license",\r\n'
      + '\t"scripts":{"test":"echo \\"license\\":\\"MIT\\""},\r\n\t"lic\\u0065nse"  : "MIT",\r\n\t"n":1.345e+06\r\n}\r\n'
    expect(changed(npm, before)).toBe(before.replace(': "MIT",', ': "SEE LICENSE IN LICENSE",'))
  })
  it.each(['{}', '{ }', '{\r\n}', '{"private":true}', '{\n    "bin":{\n      "license":"foo"\n    }\n}\n'])(
    'adds one license to %s', input => {
      expect(JSON.parse(changed(npm, input, 'legal/LICENSE')).license).toBe('SEE LICENSE IN legal/LICENSE')
    })
  it.each(['{"license":"MIT","lic\\u0065nse":"Apache-2.0"}', '[]', '{"license":"MIT",}', '{"licenses":[]}',
    '{"license":null}', '{"license":{"type":"MIT"}}', '{', '{"bad":"\0"}'])('blocks %j', s => blocked(npm, s))
})

describe('Cargo', () => {
  it('changes just the member with dotted inheritance and preserves unrelated inline arrays and comments', () => {
    const input = '[workspace]\n[workspace.package]\nlicense = "MIT"\n[package] # crate\nname="demo"\n'
      + '  license . workspace  =  true    # inherited\n[[bin]]\nname="foo"\n[[bin]]\nname="bar"\n'
      + '[dependencies]\nmy-crate = { version = "0", features = ["license"] }\n'
    expect(changed(cargo, input)).toBe(input.replace('license . workspace  =  true', 'license-file  =  "LICENSE"'))
    expect(rewriteManifest(cargo, input).warnings.join(' ')).toContain('inherited')
  })
  it.each(['license.workspace=true', 'license = {workspace=true}', 'license-file.workspace = true',
    'license-file = { workspace = true }', '"license" = "MIT"', "license-file='COPYING'"])(
    'localizes %s', field => {
      const output = changed(cargo, '[package]\nname="example"\n' + field + '\n[package.metadata]\nlicense="MIT"')
      expect(output).toMatch(/\nlicense-file\s*=\s*"LICENSE"\n\[package.metadata\]/)
      expect(output.endsWith('license="MIT"')).toBe(true)
    })
  it('keeps a comment when dropping a conflicting license expression and retargets a file', () => {
    const input = '[package]\r\nname="demo"\r\nlicense = "MIT"   # preserve me\r\nlicense-file = "OLD"\r\n'
    expect(changed(cargo, input)).toBe('[package]\r\nname="demo"\r\n# preserve me\r\nlicense-file = "LICENSE"\r\n')
  })
  it('refuses to replace a workspace license file shared with other members', () => {
    const shared = '[workspace]\nmembers=["crates/*"]\n[workspace.package]\nlicense-file="./LICENSE"\n'
    blocked(cargo, shared)
    blocked(cargo, shared + '[package]\nname="host"\nlicense-file.workspace=true\n')
    blocked(cargo, '[workspace]\npackage.license-file="LICENSE"\n')
    const safe = shared.replace('./LICENSE', 'NOTICE') + '[package]\nname="host"\nlicense-file.workspace=true\n'
    expect(changed(cargo, safe)).toContain('[workspace.package]\nlicense-file="NOTICE"')
    expect(changed(cargo, safe)).toContain('license-file="LICENSE"')
  })
  it('inserts after a header but never into a string, comment, metadata table or virtual root', () => {
    const source = '[package] # a\n  name="demo"\n  description="""\n[package]\nlicense="MIT"\n"""\n'
      + '[package.metadata.docs.rs]\nlicense = "MIT"'
    expect(changed(cargo, source)).toBe(source.replace('# a\n', '# a\n  license-file = "LICENSE"\n'))
    const workspace = '[workspace]\nmembers=["demo"]\n[workspace.package]\nlicense="MIT"'
    expect(changed(cargo, workspace)).toBe(workspace)
    expect(rewriteManifest(cargo, workspace).warnings.length).toBe(1)
    expect(changed(cargo, '[package]')).toBe('[package]\nlicense-file = "LICENSE"')
  })
  it.each(['license.workspace=false', 'license = {workspace=false}', 'license = {workspace=true, extra=1}',
    'license = "MIT"\nlicense = "MIT"', 'license = 123', '[package]', '[package.license]\nworkspace = true',
    'x = """bad', "name='bad", 'features=["foo"', 'other = "MIT" license = "wrong"'])(
    'protects ambiguous %s', s => blocked(cargo, '[package]\n' + s))
})

describe('PEP 639', () => {
  it('upgrades a legacy file, preserves existing patterns, multiline formatting, comments and CRLF', () => {
    const input = '[project] # published\nname="demo"\nlicense = { file = "COPYING" } # legacy\n'
      + 'license-files = [\n  "NOTICE",\n  \'docs/licenses/*\' # legacy notices\n]\n[tool.extra]\nlicense="MIT"\n'
    const next = input.replace('{ file = "COPYING" }', '"' + spdx + '"')
      .replace("' # legacy notices\n]", "', # legacy notices\n  \"COPYING\",\n  \"LICENSE\",\n]")
    expect(changed(py, input.replaceAll('\n', '\r\n'))).toBe(next.replaceAll('\n', '\r\n'))
  })
  it.each([
    ['[]', '["LICENSE"]'], ['[ ]', '["LICENSE" ]'], ["['NOTICE']", "['NOTICE', \"LICENSE\"]"],
    ['["README",]', '["README", "LICENSE",]'], ['["LICENSE", "doc*"]', '["LICENSE", "doc*"]'],
    ['[\n   # keep\n]', '[\n   # keep\n    "LICENSE",\n]'],
    ['[\n    "NOTICE", # keep\n]', '[\n    "NOTICE", # keep\n    "LICENSE",\n]'],
  ])('extends %s', (before, after) => {
    const next = changed(py, '[project]\nlicense-files = ' + before)
    expect(next).toBe('[project]\nlicense = "' + spdx + '"\nlicense-files = ' + after)
  })
  it('converts quoted keys and legacy inline text without touching dictionary values in other tables', () => {
    const input = '["project"]\nlicense.text = "MIT"\n[tool.project]\nlicense="other"'
    const result = changed(py, input)
    expect(result).toContain('\nlicense = "' + spdx + '"')
    expect(result.endsWith('license="other"')).toBe(true)
    expect(changed(py, '[tool.ruff]\nline-length=120')).toBe('[tool.ruff]\nline-length=120')
  })
  it.each([
    'license-files = "COPYING"', 'license-files = ["one" "two"]', 'license-files = [4]',
    'license-files = ["../COPYING"]', 'license-files = ["/LICENSE"]', 'license-files = [""]',
    'license-files = ["x",,]', 'dynamic = ["version", "license-files"]', 'dynamic = ["classifiers"]',
    'classifiers = ["License :: OSI Approved :: MIT License"]', '[tool.setuptools]\nlicense-files = ["COPYING"]',
    '[tool.poetry]\nlicense = "MIT"', '[project.license]\nfile="COPYING"', 'license={ file="../other" }',
    'license = { file = "COPYING", text = "MIT" }', 'license.files = "x"', 'license = "MIT"\n"license" = "MIT"',
  ])('does not guess how to repair %s', s => blocked(py, '[project]\n' + s))
  it.each(['==75.4.0', '<77.0.3', '>=60,<=70.0.0', '==76.*', '~=75.0', '~=76.0.0'])(
    'rejects an incompatible Python backend %s', pin => {
      blocked(py, '[build-system]\nrequires=["setuptools' + pin + '"]\nbuild-backend="setuptools.build_meta"\n[project]\n')
    })
  it('distinguishes pinned and unverified backends', () => {
    const build = '[build-system]\nrequires=["setuptools>=77.0.3"]\nbuild-backend="setuptools.build_meta"\n[project]\n'
    expect(rewriteManifest(py, build).warnings).toEqual([])
    expect(rewriteManifest(py, build.replace('77.0.3', '61')).warnings.length).toBe(1)
    expect(rewriteManifest(py, build.replace('>=77.0.3', '~=77.0.0')).blocked).toBe(false)
    blocked(py, '[build-system]\nrequires=["setuptools"]')
  })
})

describe('Docker final image metadata', () => {
  it('changes only one label in the final stage, retaining quoted words and multiline comments', () => {
    const input = 'FROM scratch as builder\nLABEL org.opencontainers.image.licenses="GPL"\n'
      + 'FROM builder AS last\nLABEL title="an example" \\\n   # keep\n  "org.opencontainers.image.licenses"="Old license" \\\n    x="k=v"\n'
    expect(changed(docker, input)).toBe(input.replace('"Old license"', '"' + spdx + '"'))
  })
  it('uses the last stage even if the builder has a matching label and preserves trailing newline policy', () => {
    const input = 'FROM alpine AS build\r\n' + expected + '\r\nFROM scratch\r\n# LABEL fake=x'
    expect(changed(docker, input)).toBe(input + '\r\n' + expected)
  })
  it('ignores payloads with fake instructions, including tab-indented heredocs and quoted terminators', () => {
    const input = "FROM scratch\nCOPY <<-'EOT' /sample\n\tFROM other\n\tLABEL org.opencontainers.image.licenses=MIT\n\tEOT\n"
    expect(changed(docker, input)).toBe(input + expected + '\n')
  })
  it('understands legacy LABEL and the Windows escape directive', () => {
    const legacy = 'FROM scratch\nLABEL org.opencontainers.image.licenses unquoted old value\n'
    expect(changed(docker, legacy)).toBe('FROM scratch\n' + expected + '\n')
    const escape = '# escape=`\r\nFROM scratch\r\nLABEL foo=bar `\r\n  org.opencontainers.image.licenses=MIT\r\n'
    expect(changed(docker, escape)).toBe(escape.replace('=MIT', '="' + spdx + '"'))
  })
  it.each(['# FROM alpine\n', 'FROM alpine\nLABEL unclosed="', 'FROM alpine\nRUN <<EOF\nFROM fake\n',
    'FROM alpine\nRUN command \\', 'FROM alpine\nLABEL key=first trailing'])('rejects ambiguous %j', s => blocked(docker, s))
})
