import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { claw } from '../claw/index.js';

// ── The dashboard's Flow Run report download (/tickets/flow-run-export/...) ──
// The rows are drawn into the PDF, so the server reads them: plain on the wire, as before (the
// dashboard sends the titles it already shows; nothing is read or stored).

/** `/tickets/flow-run-export`. Key order is the mount order. */
export const flowRunExport = route('/flow-run-export', {
  /** The Flow Run report as a PDF download (`flow-runs.pdf`), drawn from the rows sent. */
  pdf: {
    method: 'POST',
    path: '/pdf',
    body: claw.flowRunExportPdf.body,
    response: z.never(),
    file: true,
  },
});
