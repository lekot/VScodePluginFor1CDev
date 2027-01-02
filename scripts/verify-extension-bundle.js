const fs = require('fs');
const Module = require('module');
const path = require('path');

const rootDirectory = path.resolve(__dirname, '..');
const bundlePath = path.join(rootDirectory, 'dist', 'extension.js');

if (!fs.existsSync(bundlePath)) {
  throw new Error(`Extension bundle is missing: ${bundlePath}`);
}

const bundle = fs.readFileSync(bundlePath, 'utf8');
const bundledRuntimeDeps = [
  'fast-xml-parser',
  'iconv-lite',
  'js-yaml',
  'markdown-it',
  '@vscode/debugadapter',
  'sql.js',
  'zod',
  '@modelcontextprotocol/sdk',
];
const externalPattern = new RegExp(
  `\\b(?:require|import)\\(\\s*['"](?:${bundledRuntimeDeps.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?:\\/[^'"]*)?['"]\\s*\\)`,
);
const match = externalPattern.exec(bundle);
if (match) {
  throw new Error(`Extension bundle still loads a bundled runtime dependency externally: ${match[0]}`);
}

const requiredHtmlAssets = [
  'rolesEditor/rolesEditorWebview.html',
  'compositionEditor/compositionWebview.html',
  'subsystemCommandInterfaceEditor/subsystemCommandInterfaceWebview.html',
  'xdtoPackageEditor/xdtoPackageWebview.html',
  'httpServiceEditor/httpServiceWebview.html',
  'webServiceEditor/webServiceWebview.html',
  'integrationServiceEditor/integrationServiceWebview.html',
  'externalDataSourceEditor/externalDataSourceWebview.html',
  'businessProcessEditor/businessProcessWebview.html',
  'taskEditor/taskWebview.html',
  'localizationEditor/localizationWebview.html',
  'xdtoPackageCompare/xdtoPackageCompareWebview.html',
  'compareMerge/configCompareWebview.html',
  'queryBuilder/ui/queryBuilderWebview.html',
];
for (const rel of requiredHtmlAssets) {
  const htmlPath = path.join(rootDirectory, 'dist', rel);
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`Missing copied webview HTML asset: ${htmlPath}`);
  }
}

const wasmPath = path.join(rootDirectory, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
if (!fs.existsSync(wasmPath)) {
  throw new Error(`Missing sql.js WASM asset: ${wasmPath}`);
}

const templateDir = path.join(rootDirectory, 'resources', 'configuration-project');
if (!fs.existsSync(templateDir)) {
  throw new Error(`Missing configuration-project template resources: ${templateDir}`);
}

const originalLoad = Module._load;
Module._load = function loadWithVscodeStub(request, parent, isMain) {
  if (request === 'vscode') {
    return new Proxy({}, {
      get: (_target, prop) => (prop === '__esModule' ? true : () => ({ dispose() {} })),
    });
  }
  return originalLoad.call(this, request, parent, isMain);
};

try {
  const ext = require(bundlePath);
  if (typeof ext.activate !== 'function' || typeof ext.deactivate !== 'function') {
    throw new Error('Extension bundle must export activate and deactivate functions');
  }
} finally {
  Module._load = originalLoad;
}

const sizeMB = (fs.statSync(bundlePath).size / (1024 * 1024)).toFixed(2);
console.log(`Extension bundle verification passed (${sizeMB} MB)`);
