import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv } from '../js/csv.js';

test('BOM, CRLF y comillas en todos los campos', () => {
  assert.equal(toCsv(['n', 'nombre'], [[1, 'Ana "La Seño", López'], [2, null], [3, undefined]]),
    '\uFEFF"n","nombre"\r\n"1","Ana ""La Seño"", López"\r\n"2",""\r\n"3",""\r\n');
});

test('neutraliza fórmulas al abrir en Excel', () => {
  const out = toCsv(['v'], [['=1+1'], ['+504'], ['-2'], ['@x'], ['\tx'], ['\rx'], ['a=b']]);
  assert.equal(out, '\uFEFF"v"\r\n"\'=1+1"\r\n"\'+504"\r\n"\'-2"\r\n"\'@x"\r\n"\'\tx"\r\n"\'\rx"\r\n"a=b"\r\n');
});
