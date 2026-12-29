#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const REGIONS = [
  'North East',
  'North West',
  'Yorkshire and the Humber',
  'East Midlands',
  'West Midlands',
  'East of England',
  'London',
  'South East',
  'South West',
  'Wales',
  'Scotland'
];
const HEADERS = ['name', 'code', 'latitude', 'longitude', 'region'];
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSV_PATH = path.join(REPO_ROOT, 'data', 'national-rail-stations.csv');

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"' && field === '') {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field);
      if (row.some(value => value.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += character;
    }
  }

  if (quoted) throw new Error('The station CSV contains an unclosed quoted field.');
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some(value => value.trim() !== '')) rows.push(row);
  }
  if (rows.length < 2) throw new Error('The station CSV has no station rows.');

  const headers = rows[0].map(value => value.trim().toLowerCase());
  if (headers.length !== HEADERS.length || HEADERS.some((header, index) => headers[index] !== header)) {
    throw new Error(`The station CSV header must be ${HEADERS.join(',')}.`);
  }

  const codes = new Set();
  for (const [index, values] of rows.slice(1).entries()) {
    if (values.length !== HEADERS.length) {
      throw new Error(`Station CSV row ${index + 2} has ${values.length} fields; expected ${HEADERS.length}.`);
    }
    const [name, code, latitude, longitude, region] = values.map(value => value.trim());
    if (!name || !/^[A-Z]{3}$/.test(code)) {
      throw new Error(`Station CSV row ${index + 2} has a missing name or invalid station code.`);
    }
    if (codes.has(code)) throw new Error(`The station CSV contains duplicate code ${code}.`);
    codes.add(code);
    if ((latitude === '') !== (longitude === '')) {
      throw new Error(`Station CSV row ${index + 2} must provide both coordinates or leave both blank.`);
    }
    if (latitude !== '' &&
      (!Number.isFinite(Number(latitude)) || Number(latitude) < -90 || Number(latitude) > 90 ||
       !Number.isFinite(Number(longitude)) || Number(longitude) < -180 || Number(longitude) > 180)) {
      throw new Error(`Station CSV row ${index + 2} has invalid coordinates.`);
    }
    if (!REGIONS.includes(region)) throw new Error(`Station CSV row ${index + 2} has an invalid region.`);
  }
  return { rows, codes };
}

export function buildStationRow({ name, code, latitude, longitude, region }, existingCodes) {
  const stationName = String(name ?? '').trim();
  const stationCode = String(code ?? '').trim().toUpperCase();
  const lat = String(latitude ?? '').trim();
  const lon = String(longitude ?? '').trim();
  const stationRegion = String(region ?? '').trim();

  if (!stationName) throw new Error('Enter a station name.');
  if (!/^[A-Z]{3}$/.test(stationCode)) throw new Error('Enter a three-letter station code.');
  if (existingCodes.has(stationCode)) throw new Error(`Station code ${stationCode} already exists in the CSV.`);
  if ((lat === '') !== (lon === '')) throw new Error('Enter both coordinates or leave both blank.');
  if (lat !== '' &&
    (!Number.isFinite(Number(lat)) || Number(lat) < -90 || Number(lat) > 90 ||
     !Number.isFinite(Number(lon)) || Number(lon) < -180 || Number(lon) > 180)) {
    throw new Error('Enter valid latitude and longitude values.');
  }
  if (!REGIONS.includes(stationRegion)) throw new Error('Choose a valid region.');

  return [stationName, stationCode, lat, lon, stationRegion]
    .map(value => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)
    .join(',');
}

function run(command, args, options = {}) {
  try {
    const output = execFileSync(command, args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: options.stdio || 'pipe'
    });
    return typeof output === 'string' ? output.trim() : '';
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(`${command} ${args.join(' ')} failed: ${detail}`);
  }
}

function verifyRepository() {
  const remote = run('git', ['remote', 'get-url', 'origin']);
  const expectedRemote = /^(https:\/\/github\.com\/|git@github\.com:)charlie-on-trains\/my-travel(?:\.git)?$/i;
  if (!expectedRemote.test(remote)) throw new Error(`Unexpected origin remote: ${remote}`);
  if (run('git', ['branch', '--show-current']) !== 'main') {
    throw new Error('Switch to the main branch before adding a station.');
  }
  if (run('git', ['status', '--porcelain'])) {
    throw new Error('Commit or stash existing changes before running this tool.');
  }
  run('gh', ['auth', 'status'], { stdio: 'ignore' });
  if (!run('git', ['config', 'user.name']) || !run('git', ['config', 'user.email'])) {
    throw new Error('Configure git user.name and user.email before adding a station.');
  }
}

async function main() {
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    verifyRepository();
    run('git', ['pull', '--ff-only', 'origin', 'main'], { stdio: 'inherit' });

    const csv = await readFile(CSV_PATH, 'utf8');
    const { codes } = parseCsv(csv);
    console.log(`Loaded ${codes.size.toLocaleString()} stations from data/national-rail-stations.csv.`);

    const name = await prompt.question('Station name: ');
    const code = await prompt.question('Three-letter station code: ');
    const latitude = await prompt.question('Latitude (blank if unknown): ');
    const longitude = await prompt.question('Longitude (blank if unknown): ');
    console.log('Regions:');
    REGIONS.forEach((region, index) => console.log(`  ${index + 1}. ${region}`));
    const regionChoice = await prompt.question('Region number: ');
    const region = REGIONS[Number(regionChoice) - 1];
    const newRow = buildStationRow({ name, code, latitude, longitude, region }, codes);
    const updatedCsv = `${csv.replace(/[\r\n]*$/, '')}\n${newRow}\n`;

    console.log(`\nThis will add ${name.trim()} (${code.trim().toUpperCase()}) to the dataset and push a commit to main.`);
    const confirmation = await prompt.question('Continue? [y/N] ');
    if (!/^y(es)?$/i.test(confirmation.trim())) {
      console.log('Cancelled; no files were changed.');
      return;
    }

    await writeFile(CSV_PATH, updatedCsv, 'utf8');
    run('git', ['add', '--', 'data/national-rail-stations.csv']);
    run('git', ['commit', '-m', `Add ${name.trim()} station (${code.trim().toUpperCase()})`], { stdio: 'inherit' });
    run('git', ['push', 'origin', 'main'], { stdio: 'inherit' });
    console.log(`Added ${name.trim()} (${code.trim().toUpperCase()}) to the station dataset.`);
  } finally {
    prompt.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`Could not add station: ${error.message}`);
    process.exitCode = 1;
  });
}
