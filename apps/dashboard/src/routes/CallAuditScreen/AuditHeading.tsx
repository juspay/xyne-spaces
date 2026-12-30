import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from '@xyne/icons';
import { buttonVariants } from '@/components/ui/Button';
import type { Audit } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { auditFindings, resultsPath, whenText } from './auditResults.utils';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { FindingText } from './FindingText';

const LINK = cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'text-muted-foreground');

export const BackToResults = ({ deskId }: { deskId?: string | null }): ReactElement => (
  <Link
    to={resultsPath(deskId)}
    className={cn(LINK, '-ml-2.5')}
    data-track-category={CALL_AUDIT_TRACK}
    data-track-name='Back_To_Results'
  >
    <ArrowLeft aria-hidden />
    All results
  </Link>
);

interface AuditHeadingProps {
  audit: Audit;
  /** The desk's name, or that it is of uploads. */
  auditOf: string | undefined;
  runBy: string;
  canSeeRun: boolean;
}

/** What an audit is, and while it runs, how far it is. */
export const AuditHeading = ({
  audit,
  auditOf,
  runBy,
  canSeeRun,
}: AuditHeadingProps): ReactElement => {
  const progress = auditFindings(audit).find(({ tone }) => tone === 'running');
  return (
    <div className='flex flex-col gap-2'>
      <div className='flex items-center justify-between'>
        <BackToResults deskId={audit.deskId} />
        {canSeeRun && (
          <Link
            to={`/workflows/runs/${encodeURIComponent(audit.id)}`}
            className={cn(LINK, '-mr-3')}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='View_Run'
          >
            View run
          </Link>
        )}
      </div>
      <div className='flex flex-col gap-0.5'>
        <h1 className='text-xl font-semibold tracking-tight text-foreground'>
          {audit.ruleBookNames.join(', ')}
        </h1>
        <p className='break-words text-sm text-muted-foreground'>
          {[auditOf, whenText(audit.createdAt), `by ${runBy}`].filter(Boolean).join(' · ')}
        </p>
      </div>
      <div aria-live='polite' className='empty:-mt-2'>
        {progress && <FindingText finding={progress} />}
      </div>
    </div>
  );
};
