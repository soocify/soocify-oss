import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_ROOT = path.join(FRONTEND_ROOT, 'src');

const PATH_ALIASES = [
  ['@/', SRC_ROOT],
  ['@components/', path.join(SRC_ROOT, 'components')],
  ['@pages/', path.join(SRC_ROOT, 'pages')],
  ['@hooks/', path.join(SRC_ROOT, 'hooks')],
  ['@utils/', path.join(SRC_ROOT, 'utils')],
  ['@services/', path.join(SRC_ROOT, 'services')],
  ['@store/', path.join(SRC_ROOT, 'store')],
  ['@types/', path.join(SRC_ROOT, 'types')],
  ['@styles/', path.join(SRC_ROOT, 'styles')],
];

const FILE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx'];
const INDEX_FILES = ['index.ts', 'index.tsx', 'index.mts', 'index.js', 'index.mjs'];

function isExistingFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveCandidate(basePath) {
  if (isExistingFile(basePath)) return basePath;

  for (const ext of FILE_EXTENSIONS) {
    const withExt = `${basePath}${ext}`;
    if (isExistingFile(withExt)) return withExt;
  }

  for (const indexFile of INDEX_FILES) {
    const indexPath = path.join(basePath, indexFile);
    if (isExistingFile(indexPath)) return indexPath;
  }

  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('node:')) {
    return nextResolve(specifier, context);
  }

  for (const [prefix, targetDir] of PATH_ALIASES) {
    if (specifier.startsWith(prefix)) {
      const candidate = path.join(targetDir, specifier.slice(prefix.length));
      const resolved = resolveCandidate(candidate);
      if (resolved) {
        return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
    }
  }

  if (
    (specifier.startsWith('./') || specifier.startsWith('../')) &&
    context.parentURL?.startsWith('file://') &&
    !context.parentURL.includes('/node_modules/')
  ) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    const candidate = path.resolve(parentDir, specifier);
    const resolved = resolveCandidate(candidate);
    if (resolved) {
      return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
  }

  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('file://')) {
    const pathname = new URL(url).pathname;
    if (
      !pathname.includes('/node_modules/') &&
      (pathname.endsWith('.ts') || pathname.endsWith('.tsx') || pathname.endsWith('.mts'))
    ) {
      const filePath = fileURLToPath(url);
      const source = readFileSync(filePath, 'utf8');
      const { outputText } = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
          isolatedModules: true,
          verbatimModuleSyntax: false,
        },
      });

      return {
        format: 'module',
        shortCircuit: true,
        source: outputText,
      };
    }
  }

  return nextLoad(url, context);
}
