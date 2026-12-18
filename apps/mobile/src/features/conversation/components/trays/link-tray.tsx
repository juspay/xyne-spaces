import { useCallback, useEffect, useRef, type ReactElement } from 'react';
import { Platform, type TextInputInstance } from 'react-native';

import {
  useChatInputActions,
  useChatInputHandlers,
  useChatInputPanelState,
} from '@/src/components/input-composer';
import { normalizeHref } from '@/src/components/input-composer/input-composer-link-modal';

import { FIND_ANDROID_FOCUS_DELAY_MS } from '../../constants/conversation';
import { TrayActionButton } from './tray-action-button';
import { TrayCard, TrayCardSection, useTrayClose } from './tray-card';
import { TrayTextField } from './tray-row';

/** The typing bar's "Add link", in place of the classic link modal, while the composer asks for it. */
export function LinkTray(): ReactElement | null {
  const { isLinkModalOpen } = useChatInputPanelState();
  return isLinkModalOpen ? <LinkTrayCard /> : null;
}

/**
 * The classic modal's text and URL over the composer's link state, in the
 * "+" tray's card. Add sets the link over the selection, as the modal's Apply does.
 */
function LinkTrayCard(): ReactElement {
  const { inputRef } = useChatInputHandlers();
  const { linkModal } = useChatInputPanelState();
  const { closeLinkModal, setLinkModalText, setLinkModalUrl } = useChatInputActions();
  const { motion, dismiss } = useTrayClose(closeLinkModal, { hidesKeyboard: true });
  const textRef = useRef<TextInputInstance>(null);
  const urlRef = useRef<TextInputInstance>(null);
  const href = normalizeHref(linkModal.url);
  const canAdd = href.length > 0 && (linkModal.text.trim().length > 0 || !!linkModal.selection);

  // Selected words are already the text, so the URL takes the keyboard; Android
  // drops a focus asked for before the window settles, as the find field does.
  const focusUrl = (linkModal.selection?.text ?? '').trim().length > 0;
  useEffect(() => {
    const focus = (): void => (focusUrl ? urlRef : textRef).current?.focus();
    if (Platform.OS !== 'android') {
      focus();
      return undefined;
    }
    const timer = setTimeout(focus, FIND_ANDROID_FOCUS_DELAY_MS);
    return (): void => clearTimeout(timer);
  }, [focusUrl]);

  const add = useCallback((): void => {
    const text = linkModal.text.trim() || href;
    if (!href || !text) return;
    const start = linkModal.selection?.start ?? 0;
    const end = linkModal.selection?.end ?? start;
    inputRef.current?.setLink(start, end, text, href);
    dismiss();
  }, [
    dismiss,
    href,
    inputRef,
    linkModal.selection?.end,
    linkModal.selection?.start,
    linkModal.text,
  ]);

  return (
    <TrayCard
      motion={motion}
      title='Add link'
      dragToClose={false}
      avoidKeyboard
      onDismiss={dismiss}
      footer={<TrayActionButton label='Add' tone='primary' disabled={!canAdd} onPress={add} />}
    >
      <TrayCardSection last={false}>
        <TrayTextField
          inputRef={textRef}
          label='Link text'
          value={linkModal.text}
          onChangeText={setLinkModalText}
          placeholder='Text to show'
          autoCapitalize='sentences'
          returnKeyType='next'
          submitBehavior='submit'
          onSubmitEditing={() => urlRef.current?.focus()}
        />
      </TrayCardSection>
      <TrayCardSection last={false}>
        <TrayTextField
          inputRef={urlRef}
          label='Link URL'
          value={linkModal.url}
          onChangeText={setLinkModalUrl}
          placeholder='https://example.com'
          autoCapitalize='none'
          autoCorrect={false}
          keyboardType='url'
          returnKeyType='done'
          onSubmitEditing={() => {
            if (canAdd) add();
          }}
        />
      </TrayCardSection>
    </TrayCard>
  );
}
