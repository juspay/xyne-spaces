// Fixtures for react.yml, run by `semgrep --test .semgrep/owasp`.
import DOMPurify from 'dompurify';

export function Unsafe({ html }) {
  // ruleid: owasp-a03-react-inner-html
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}

export function Sanitized({ html }) {
  // ok: owasp-a03-react-inner-html
  return <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(html) }} />;
}
