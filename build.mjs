import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const assets = new URL('./public/', import.meta.url);
const readAsset = name => readFileSync(new URL(name, assets), 'utf8').replace(/\r\n/g,'\n');

// The public modules use named exports and relative named imports only.
// Give each dependency its own scope and initialize shared dependencies once.
function scriptFor(read) {
  const compiled = new Map();
  const active = new Set();
  const chunks = ['const __dopaModules = Object.create(null);'];
  function compile(name) {
    if (compiled.has(name)) return compiled.get(name);
    if (active.has(name)) throw new Error('Circular import in ' + name);
    active.add(name);
    const names = new Map();
    let source = read(name).replace(
      /^([ \t]*)import\s*\{([^}]*)\}\s*from\s*['"]\.\/([\w.-]+\.mjs)['"]\s*;?/gm,
      (_, indent, list, dependency) => {
        const exported = compile(dependency);
        const bindings = [];
        for (const item of list.split(',').map(s => s.trim()).filter(Boolean)) {
          const [key, alias] = item.split(/\s+as\s+/);
          if (!exported.has(key)) throw new Error(dependency + ' does not export ' + key);
          bindings.push(alias ? key + ': ' + alias : key);
        }
        return indent + 'const {' + bindings.join(', ') + '} = __dopaModules["' + dependency + '"];\n';
      },
    );
    source = source.replace(/^export\s+((?:async\s+)?function|const|let|class)\s+([\w$]+)/gm,
      (_, kind, key) => {
        names.set(key, key);
        return kind + ' ' + key;
      });
    source = source.replace(/^export\s*\{([^}]*)\}\s*;?/gm, (_, list) => {
      for (const item of list.split(',').map(s => s.trim()).filter(Boolean)) {
        const [key, alias] = item.split(/\s+as\s+/);
        names.set(alias || key, key);
      }
      return '';
    });
    if (/^\s*(?:import|export)\b/m.test(source)) throw new Error('Unsupported module syntax in ' + name);
    const props = Array.from(names, ([key, local]) => key + ': ' + local).join(', ');
    chunks.push(name === 'game.mjs' ? source :
      '__dopaModules["' + name + '"] = (() => {\n' + source + '\nreturn {' + props + '};\n})();');
    active.delete(name);
    compiled.set(name, names);
    return names;
  }
  compile('game.mjs');
  return chunks.join('\n').replace(/<\/script/gi, '<\\/script');
}

export function buildPage(read = readAsset) {
  const html = read('index.html');
  const cssTag = /<link rel="stylesheet" href="(?:\.\/)?game\.css(?:\?[^"]*)?">/;
  const jsTag = /<script type="module" src="(?:\.\/)?game\.mjs(?:\?[^"]*)?"><\/script>/;
  if (!cssTag.test(html) || !jsTag.test(html)) throw new Error('Cannot find game.css or game.mjs in index.html');
  const avatar = 'data:image/svg+xml;base64,' + Buffer.from(read('volt.svg')).toString('base64');
  return html.replace(cssTag, () => '<style>\n' + read('game.css') + '\n</style>')
    .replace(jsTag, () => '<script type="module">\n' + scriptFor(read) + '\n</script>')
    .replace(/(?:\.\/)?volt\.svg/g, () => avatar);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pages = new URL('./docs/', import.meta.url);
  const {url}=JSON.parse(readFileSync(new URL('online.json',pages),'utf8'));
  if(typeof url!=='string'||!/^https:\/\/[a-z0-9][a-z0-9-]*\.up\.railway\.app\/?$/.test(url))
    throw new Error('docs/online.json にRailwayの公開URLを指定してください。');
  // Pages serves the client assets independently of the game API.
  const script=scriptFor(readAsset);
  const css=readAsset('game.css').trimEnd()+'\n';
  const revision=createHash('sha256').update(script).update(css).digest('hex').slice(0,12);
  const play=readAsset('index.html')
    .replace('<html lang="ja">','<html lang="ja" data-server="'+new URL(url).href+'">')
    .replace('src="game.mjs"','src="./game.js?v='+revision+'"')
    .replace('href="game.css"','href="./game.css?v='+revision+'"');
  writeFileSync(new URL('play.html',pages),play,'utf8');
  writeFileSync(new URL('game.js',pages),script,'utf8');
  writeFileSync(new URL('game.css',pages),css,'utf8');
  writeFileSync(new URL('volt.svg',pages),readAsset('volt.svg'),'utf8');
  // The self-contained build stays in the ignored local output directory.
  const html = buildPage().replace('<html lang="ja">','<html lang="ja" data-practice>');
  const out = new URL('./outputs/', import.meta.url);
  const file = new URL('ドパ素数大富豪.html', out);
  mkdirSync(out, { recursive: true });
  writeFileSync(file, html, 'utf8');
  console.log(fileURLToPath(file));
}
