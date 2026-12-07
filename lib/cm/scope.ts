// Data scope for the Central Market admin API. Real reports use no scope param (real data only);
// the Test activity page passes ?scope=test to read the sandbox rows (is_test = true) instead.
export function cmScope(sp: URLSearchParams): boolean {
  return sp.get('scope') === 'test'
}

/** The scope name the UI shows ('test' or 'real'), echoed in responses. */
export const cmScopeName = (test: boolean): 'test' | 'real' => (test ? 'test' : 'real')
