import {beforeEach, describe, expect, it, vi} from 'vitest';
import {applySheetValues, getBaseValue, loadOverrides, resetToBase, saveOverrides} from './overrides';
import {parseSheetRows} from './sheets';
import {createInstance, type BackendModule, type i18n as I18n} from 'i18next';
import {setupI18nEditor} from './setup';

// setupI18nEditor가 건드리는 표면만 stub: use(postProcessor 등록), options.postProcess(병합),
// getDataByLanguage(initOverrideBase가 base 스냅샷할 때 읽음), addResourceBundle(applyOverrides).
function mockI18n(postProcess?: string | string[]): I18n {
  return {
    language: 'ko',
    options: {postProcess},
    use: vi.fn(),
    addResourceBundle: vi.fn(),
    changeLanguage: vi.fn().mockResolvedValue(undefined),
    getDataByLanguage: () => ({translation: {}}),
  } as unknown as I18n;
}

beforeEach(() => {
  window.localStorage.clear();
});

describe('setupI18nEditor', () => {
  it('devKeyMarker postProcessor를 등록하고 전역 postProcess에 편입한다', async () => {
    const i18n = mockI18n();
    await setupI18nEditor(i18n, ['ko', 'ja', 'en']);

    expect(i18n.use).toHaveBeenCalledOnce();
    const processor = (i18n.use as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(processor.name).toBe('devKeyMarker');
    expect(i18n.options.postProcess).toEqual(['devKeyMarker']);
  });

  it('기존 postProcess를 보존하며 중복 없이 추가한다', async () => {
    const arr = mockI18n(['interval', 'devKeyMarker']);
    await setupI18nEditor(arr, ['ko']);
    expect(arr.options.postProcess).toEqual(['interval', 'devKeyMarker']);

    const str = mockI18n('interval');
    await setupI18nEditor(str, ['ko']);
    expect(str.options.postProcess).toEqual(['interval', 'devKeyMarker']);
  });

  it('멱등: 같은 인스턴스로 두 번 호출해도 1회만 setup한다', async () => {
    const i18n = mockI18n();
    await setupI18nEditor(i18n, ['ko']);
    await setupI18nEditor(i18n, ['ko']);
    expect(i18n.use).toHaveBeenCalledOnce();
  });

  it('지연 로드한 원본과 저장된 override를 구분하고 시트에서 다른 값만 반영한다', async () => {
    const i18n = createInstance();
    const languages = ['en', 'ko'];
    const backend: BackendModule = {
      type: 'backend',
      init() {},
      read(_lng, _ns, done) {
        queueMicrotask(() => done(null, {title: '제목', body: '본문', saved: '원본'}));
      },
    };
    await i18n.use(backend).init({
      lng: 'en', fallbackLng: false, partialBundledLanguages: true,
      resources: {en: {translation: {title: 'Title', body: 'Body'}}},
    });
    expect(i18n.hasResourceBundle('ko', 'translation')).toBe(false);
    saveOverrides({ko: {saved: '수정'}});
    const load = vi.spyOn(i18n, 'loadLanguages');
    const setup = setupI18nEditor(i18n, languages);
    expect(setupI18nEditor(i18n, languages)).toBe(setup);
    await setup;
    expect(load).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledWith(['ko']);
    expect(getBaseValue('ko', 'saved')).toBe('원본');
    expect(i18n.t('saved', {lng: 'ko'})).toBe('수정');

    const cells = parseSheetRows(
      [['title', 'Title', '제목'], ['body', 'Body', '새 본문'], ['saved', '', '수정']],
      languages, 0, {en: 1, ko: 2}
    );
    expect(applySheetValues(i18n, loadOverrides(), languages, cells)).toEqual({
      count: 1, next: {ko: {saved: '수정', body: '새 본문'}},
    });
    expect(i18n.t('body', {lng: 'ko'})).toBe('새 본문');
    resetToBase(i18n);
    expect(i18n.t('body', {lng: 'ko'})).toBe('본문');
  });

  it('백엔드 없이 번들한 원본은 추가 로드 없이 사용한다', async () => {
    const i18n = createInstance();
    await i18n.init({lng: 'en', resources: {en: {translation: {title: 'Title'}}}});
    const load = vi.spyOn(i18n, 'loadLanguages');
    await setupI18nEditor(i18n, ['en']);
    expect(load).not.toHaveBeenCalled();
    expect(getBaseValue('en', 'title')).toBe('Title');
  });

  it('언어 로드에 실패하면 빈 원본으로 진행하지 않는다', async () => {
    const i18n = createInstance();
    const backend: BackendModule = {
      type: 'backend',
      init() {},
      read(_lng, _ns, done) {
        done(new Error('offline'), false);
      },
    };
    await i18n.use(backend).init({
      lng: 'en', fallbackLng: false, partialBundledLanguages: true,
      resources: {en: {translation: {title: 'Title'}}},
    });
    await expect(setupI18nEditor(i18n, ['en', 'ko'])).rejects.toThrow('ko');
  });
});
