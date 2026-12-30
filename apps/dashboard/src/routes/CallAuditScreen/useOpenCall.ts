import { useLocation, useNavigate, useSearchParams, type LinkProps } from 'react-router-dom';

interface OpenCall {
  /** Null while no call is open. */
  openId: string | null;
  /** What a link to a call takes. */
  linkTo: (callId: string) => Pick<LinkProps, 'to' | 'replace' | 'state'>;
  open: (callId: string) => void;
  close: () => void;
}

/**
 * The call that is open in an audit, kept in the URL. Opening one is a step in the history and going on
 * to the next is not, so Back closes the call, however many were looked at.
 */
export function useOpenCall(): OpenCall {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { fromList?: boolean } | null };

  const openId = params.get('call');
  /** Whether the step before this one is the list, and not the page that a link was opened from. */
  const fromList = openId === null || state?.fromList === true;

  const searchWith = (callId: string | null): string => {
    const next = new URLSearchParams(params);
    if (callId) next.set('call', callId);
    else next.delete('call');
    return `?${next.toString()}`;
  };

  const linkTo: OpenCall['linkTo'] = callId => ({
    to: searchWith(callId),
    replace: openId !== null,
    state: { fromList },
  });

  return {
    openId,
    linkTo,
    open: (callId): void => {
      const { to, ...options } = linkTo(callId);
      void navigate(to, options);
    },
    close: (): void => {
      if (fromList) void navigate(-1);
      else void navigate(searchWith(null), { replace: true });
    },
  };
}
