import {describe, expect, it} from 'vitest';
import type {Language} from './types';
import {a1, computeUpsert, type Diff, groupDiffsByKey, numCols, parseSheetRows, providedLangs, sameDiffs} from './sheets';

// 기본 레이아웃 A:key(0) B:memo(1) C:ko(2) D:ja(3) E:en(4) → row = [key, memo, ko, ja, en]
const LANGS: Language[] = ['ko', 'ja', 'en'];
const KEY_COL = 0;
const LANG_COL: Record<Language, number> = {ko: 2, ja: 3, en: 4};

describe('a1', () => {
  it('탭명을 따옴표로 감싸고 작은따옴표를 이스케이프해 URL 인코딩한다', () => {
    expect(decodeURIComponent(a1('Web(game)', 'B2:F'))).toBe("'Web(game)'!B2:F");
    expect(decodeURIComponent(a1("it's", 'B2'))).toBe("'it''s'!B2");
  });
});

describe('providedLangs', () => {
  it('실제 값이 있는 언어만 반환(빈 객체·누락 언어 제외)', () => {
    const overrides = {ko: {a: '1'}, ja: {}, en: undefined};
    expect(providedLangs(overrides, LANGS)).toEqual(['ko']);
  });
});

describe('numCols', () => {
  it('keyCol과 langCol 인덱스 중 최대 + 1을 행 길이로 본다', () => {
    expect(numCols(KEY_COL, LANG_COL)).toBe(5); // max(0,2,3,4)+1
  });

  it('keyCol이 가장 큰 경우도 반영한다', () => {
    expect(numCols(9, {ko: 2, ja: 3, en: 4})).toBe(10);
  });
});

describe('parseSheetRows', () => {
  it('시트의 리터럴 \\n을 실제 개행으로 되돌린다', () => {
    const rows = [['k', 'm', 'a\\nb', '', '']];
    expect(parseSheetRows(rows, LANGS, KEY_COL, LANG_COL)).toEqual([{key: 'k', lang: 'ko', value: 'a\nb'}]);
  });

  it('값 있는 셀만 (key, lang, value)로 펼친다', () => {
    const rows = [
      ['greeting', 'memo', '안녕', 'こんにちは', 'hi'],
      ['empty.en', 'm', '', '', 'only-en'],
    ];
    expect(parseSheetRows(rows, LANGS, KEY_COL, LANG_COL)).toEqual([
      {key: 'greeting', lang: 'ko', value: '안녕'},
      {key: 'greeting', lang: 'ja', value: 'こんにちは'},
      {key: 'greeting', lang: 'en', value: 'hi'},
      {key: 'empty.en', lang: 'en', value: 'only-en'},
    ]);
  });

  it('key 빈 행과 누락 셀(undefined)은 건너뛴다', () => {
    const rows = [
      ['', 'm', '버려짐'],
      ['k', 'm'], // 언어 셀 모두 누락
    ];
    expect(parseSheetRows(rows, LANGS, KEY_COL, LANG_COL)).toEqual([]);
  });
});

describe('computeUpsert', () => {
  it('기존 행은 셀만 교체하고, 같은 값은 변경하지 않는다', () => {
    const existing = [['greeting', 'memo', '안녕', 'こ', 'hi']];
    const overrides = {ko: {greeting: '반가워'}, en: {greeting: 'hi'}}; // ko만 실제 변경
    const {values, diffs} = computeUpsert(existing, overrides, LANGS, KEY_COL, LANG_COL);
    expect(values[0]).toEqual(['greeting', 'memo', '반가워', 'こ', 'hi']);
    expect(diffs).toEqual([{key: 'greeting', lang: 'ko', asIs: '안녕', toBe: '반가워', isNew: false}]);
  });

  it.each(['a\\r\\nb\\tc', 'a\r\nb\tc', 'a\r\\nb\tc'])('내용이 같으면 시트 표기 %j를 보존한다', cell => {
    const existing = [['k', '', cell, '', '']];
    const {values, diffs, changedCells} = computeUpsert(existing, {ko: {k: 'a\r\nb\tc'}}, LANGS, KEY_COL, LANG_COL);
    expect(values).toEqual(existing);
    expect(diffs).toEqual([]);
    expect(changedCells).toEqual([]);
  });

  it('중복 행 중 내용이 다른 셀만 시트 표기로 미리보고 쓴다', () => {
    const existing = [['k', '', 'a\r\nb\tc'], ['k', '', 'old\\nb']];
    const {values, diffs, changedCells} = computeUpsert(existing, {ko: {k: 'a\r\nb\tc'}}, LANGS, KEY_COL, LANG_COL);
    expect(changedCells).toEqual([{r: 1, c: 2}]);
    expect(values[0][2]).toBe('a\r\nb\tc');
    expect(values[1][2]).toBe('a\\r\\nb\\tc');
    expect(diffs).toEqual([{key: 'k', lang: 'ko', asIs: 'old\\nb', toBe: values[1][2], isNew: false}]);
  });

  it('새 행은 일반 역슬래시를 보존하고 제어문자만 변환해 다시 가져올 수 있다', () => {
    const value = 'C:\\docs\\\n끝';
    const {values, diffs} = computeUpsert([], {ko: {k: value}}, LANGS, KEY_COL, LANG_COL);
    expect(values[0][2]).toBe('C:\\docs\\\\n끝');
    expect(diffs[0].toBe).toBe(values[0][2]);
    expect(parseSheetRows(values, LANGS, KEY_COL, LANG_COL)).toEqual([{key: 'k', lang: 'ko', value}]);
  });

  it('override가 리터럴 표기 자체여도 똑같은 셀을 다시 쓰지 않는다', () => {
    const {diffs, changedCells} = computeUpsert([['k', '', 'a\\nb']], {ko: {k: 'a\\nb'}}, LANGS, KEY_COL, LANG_COL);
    expect(diffs).toEqual([]);
    expect(changedCells).toEqual([]);
  });

  it('없는 key는 행을 추가하고 isNew=true', () => {
    const {values, diffs} = computeUpsert([], {ko: {brandnew: '새값'}}, LANGS, KEY_COL, LANG_COL);
    expect(values).toEqual([['brandnew', '', '새값', '', '']]);
    expect(diffs).toEqual([{key: 'brandnew', lang: 'ko', asIs: '', toBe: '새값', isNew: true}]);
  });

  it('trailing 빈 셀이 생략된 기존 행을 cols 길이로 패딩한다', () => {
    const existing = [['k']]; // ko/ja/en 셀이 생략된 행
    const {values} = computeUpsert(existing, {ja: {k: 'やあ'}}, LANGS, KEY_COL, LANG_COL);
    expect(values[0]).toEqual(['k', '', '', 'やあ', '']);
  });

  it('currentByKey: 변경된 key의 모든 언어 기존값을 스냅샷한다', () => {
    const existing = [['greeting', 'm', '안녕', 'こ', 'hi']];
    const {currentByKey} = computeUpsert(existing, {ko: {greeting: '반가워'}}, LANGS, KEY_COL, LANG_COL);
    expect(currentByKey.greeting).toEqual({ko: '안녕', ja: 'こ', en: 'hi'});
  });

  it('key가 중복된 행은 모두 갱신한다(하나만 고쳐 stale 행이 남지 않게)', () => {
    const existing = [
      ['greeting', 'm', '안녕', 'こ', 'hi'],
      ['other', 'm', 'x', 'y', 'z'],
      ['greeting', 'm', '안녕', 'こ', 'hi'],
    ];
    const {values, diffs, changedCells} = computeUpsert(existing, {ko: {greeting: '반가워'}}, LANGS, KEY_COL, LANG_COL);
    expect(values[0][2]).toBe('반가워');
    expect(values[2][2]).toBe('반가워'); // 중복 행도 갱신
    expect(changedCells).toEqual([{r: 0, c: 2}, {r: 2, c: 2}]);
    expect(diffs).toEqual([{key: 'greeting', lang: 'ko', asIs: '안녕', toBe: '반가워', isNew: false}]); // diff는 1건
  });

  it('A열·memo·다른 언어·행 순서를 보존한다', () => {
    const existing = [
      ['a', 'memoA', 'ko-a', 'ja-a', 'en-a'],
      ['b', 'memoB', 'ko-b', 'ja-b', 'en-b'],
    ];
    const {values} = computeUpsert(existing, {en: {b: 'en-b-new'}}, LANGS, KEY_COL, LANG_COL);
    expect(values[0]).toEqual(['a', 'memoA', 'ko-a', 'ja-a', 'en-a']);
    expect(values[1]).toEqual(['b', 'memoB', 'ko-b', 'ja-b', 'en-b-new']);
  });
});

describe('groupDiffsByKey', () => {
  it('key별로 묶고 첫 등장 순서를 유지한다', () => {
    const diffs: Diff[] = [
      {key: 'b', lang: 'ko', asIs: '', toBe: '1', isNew: true},
      {key: 'a', lang: 'ko', asIs: '', toBe: '2', isNew: true},
      {key: 'b', lang: 'en', asIs: '', toBe: '3', isNew: true},
    ];
    const grouped = groupDiffsByKey(diffs);
    expect(grouped.map(([k]) => k)).toEqual(['b', 'a']);
    expect(grouped[0][1]).toEqual({ko: diffs[0], en: diffs[2]});
  });
});

describe('sameDiffs', () => {
  const base: Diff[] = [
    {key: 'a', lang: 'ko', asIs: 'x', toBe: 'y', isNew: false},
    {key: 'b', lang: 'en', asIs: '', toBe: 'z', isNew: true},
  ];
  it('순서가 달라도 같은 내용이면 true', () => {
    expect(sameDiffs(base, [base[1], base[0]])).toBe(true);
  });
  it('asIs가 달라지면(그 사이 시트 편집) false', () => {
    const changed: Diff[] = [{...base[0], asIs: '누가바꿈'}, base[1]];
    expect(sameDiffs(base, changed)).toBe(false);
  });
  it('개수가 다르면 false', () => {
    expect(sameDiffs(base, [base[0]])).toBe(false);
  });
});
