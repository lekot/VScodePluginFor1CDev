const fs = require('fs');
const path = require('path');
const { bundleQueryBuilderVisitor } = require('./bundle-query-builder-visitor');
const { bundleDcsQueryCore } = require('./bundle-dcs-query-core');

bundleQueryBuilderVisitor();
bundleDcsQueryCore();

const sources = [
  'src/rolesEditor/rolesEditorWebview.html',
  'src/compositionEditor/compositionWebview.html',
  'src/subsystemCommandInterfaceEditor/subsystemCommandInterfaceWebview.html',
  'src/xdtoPackageEditor/xdtoPackageWebview.html',
  'src/httpServiceEditor/httpServiceWebview.html',
  'src/webServiceEditor/webServiceWebview.html',
  'src/integrationServiceEditor/integrationServiceWebview.html',
  'src/externalDataSourceEditor/externalDataSourceWebview.html',
  'src/businessProcessEditor/businessProcessWebview.html',
  'src/taskEditor/taskWebview.html',
  'src/localizationEditor/localizationWebview.html',
  'src/xdtoPackageCompare/xdtoPackageCompareWebview.html',
  'src/compareMerge/configCompareWebview.html',
  'src/queryBuilder/ui/queryBuilderWebview.html',
];

const outDirs = ['dist', 'out/src'];

for (const src of sources) {
  const rel = src.replace(/^src\//, '');
  for (const outDir of outDirs) {
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}
