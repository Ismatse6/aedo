export type ParseProblem = 'password' | 'broken' | 'scanned' | 'reader' | 'photo' | 'blurry' | 'empty' | 'unsupported' | 'old' | 'drm' | 'fetch' | 'needs-server' | 'gone';

export class ParseError extends Error {
  constructor(public problem: ParseProblem) {
    super(problem);
    this.name = 'ParseError';
  }
}
