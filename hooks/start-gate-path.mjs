import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';

export function inside(file, directory, strict = false) {
  const relative = path.relative(directory, file);
  return (!strict || relative !== '') && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolveTarget(target, cwd) {
  const original = path.resolve(cwd, target);
  let current = path.isAbsolute(target) ? path.parse(target).root : realpathSync(cwd);
  let parts = target.slice(path.isAbsolute(target) ? path.parse(target).root.length : 0).split(path.sep);
  const visited = [current];
  let missing = false;
  let uncertain = false;
  let links = 0;
  while (parts.length) {
    const part = parts.shift();
    if (!part || part === '.') continue;
    if (part === '..') {
      if (missing) uncertain = true;
      current = path.dirname(current);
      visited.push(current);
      continue;
    }
    current = path.join(current, part);
    visited.push(current);
    if (missing) continue;
    let info;
    try { info = lstatSync(current); } catch (error) {
      if (error.code === 'ENOENT') { missing = true; continue; }
      uncertain = true;
      break;
    }
    if (info.isSymbolicLink()) {
      if (++links > 40) { uncertain = true; break; }
      let link;
      try { link = readlinkSync(current); } catch { uncertain = true; break; }
      current = path.isAbsolute(link) ? path.parse(link).root : path.dirname(current);
      parts = link.slice(path.isAbsolute(link) ? path.parse(link).root.length : 0).split(path.sep).concat(parts);
      visited.push(current);
    } else if (!info.isDirectory() && parts.some(p => p && p !== '.')) {
      uncertain = true;
      break;
    }
  }
  return { original, resolved: current, visited, uncertain };
}

export function originalDirectory(file) {
  const root = path.parse(file).root;
  let current = root;
  for (const part of path.dirname(file).slice(root.length).split(path.sep).filter(Boolean)) {
    const next = path.join(current, part);
    try {
      if (lstatSync(next).isSymbolicLink()) return current;
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return existingDirectory(current);
      throw error;
    }
    current = next;
  }
  return existingDirectory(current);
}

export function existingDirectory(value) {
  let current = value;
  for (;;) {
    try {
      if (lstatSync(current).isDirectory()) return current;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) throw new Error('directory unavailable');
    current = parent;
  }
}
