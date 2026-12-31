import { type ReactElement, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';
import { ShieldCheck } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';
import {
  useEncryptionBootstrap,
  CODE_LENGTH,
  ENTER_FULL_CODE,
  RESEND_COOLDOWN_MS,
  formatCountdown,
  normalizeCode,
  resendAvailableAt,
  resendOutcome,
  thrownNotice,
  verifyOutcome,
  type VerificationNotice,
  type VerificationOutcome,
} from '@xyne/shared/hooks';
import { XyneLogo } from '@/src/assets/icons/XyneLogo';
import { AuthButton } from '@/src/components/auth/auth-button';
import { useAuth } from '@/src/contexts/AuthContext';

/**
 * Shown in place of the app while this device's transit key waits for the code emailed to the
 * member (the encryption service's TRANSIT_KEY_OTP_MODE=enforce): Zero stays closed until the
 * key is verified. On the right code the bootstrap finishes and ZeroProvider replaces this
 * screen with the app. Mirrors the dashboard's TransitKeyVerification; the decisions live in
 * the shared helpers.
 */
export function TransitKeyVerificationScreen(): ReactElement | null {
  const { verification, submitVerificationCode, resendVerificationCode, reset } =
    useEncryptionBootstrap();
  const { signOut } = useAuth();

  const background = useCSSVariable('--color-auth-background') as string;
  const primaryText = useCSSVariable('--color-auth-primary-text') as string;
  const secondaryText = useCSSVariable('--color-auth-secondary-text') as string;
  const inputBackground = useCSSVariable('--color-auth-input-bg') as string;
  const inputBorder = useCSSVariable('--color-auth-input-border') as string;
  const inputText = useCSSVariable('--color-auth-input-text') as string;
  const placeholderText = useCSSVariable('--color-auth-placeholder') as string;
  const linkText = useCSSVariable('--color-auth-link') as string;
  const errorText = useCSSVariable('--color-auth-error') as string;

  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [notice, setNotice] = useState<VerificationNotice | null>(null);
  const [closed, setClosed] = useState(false);
  const [resendBlocked, setResendBlocked] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const inputRef = useRef<TextInputInstance>(null);
  // State updates land after the next render; this stops a second submit in between.
  const submitLock = useRef(false);

  const challengeId = verification?.challenge.challengeId;
  const expiresAt = verification?.challenge.expiresAt;
  // A new challenge takes codes again; its code can be resent only a minute after it was sent.
  useEffect(() => {
    setClosed(false);
    inputRef.current?.focus();
    if (expiresAt === undefined) return;
    const current = Date.now();
    const availableAt = resendAvailableAt(expiresAt);
    setNow(current);
    setCooldownUntil(availableAt > current ? availableAt : null);
  }, [challengeId, expiresAt]);

  useEffect(() => {
    if (cooldownUntil === null) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= cooldownUntil) setCooldownUntil(null);
    }, 1000);
    return (): void => clearInterval(timer);
  }, [cooldownUntil]);

  if (!verification) return null;
  const { maskedEmail } = verification.challenge;
  const cooldownLeft = cooldownUntil === null ? 0 : Math.max(0, cooldownUntil - now);

  const apply = (next: VerificationOutcome): void => {
    setNotice(next.notice);
    if (next.closed) setClosed(true);
    if (next.resendBlocked) setResendBlocked(true);
    if (next.cooldown) {
      const start = Date.now();
      setNow(start);
      setCooldownUntil(start + RESEND_COOLDOWN_MS);
    }
    if (next.clearCode) setCode('');
  };

  const submit = async (value: string): Promise<void> => {
    if (submitLock.current) return;
    if (value.length !== CODE_LENGTH) {
      setNotice(ENTER_FULL_CODE);
      inputRef.current?.focus();
      return;
    }
    submitLock.current = true;
    setSubmitting(true);
    setNotice(null);
    try {
      const result = await submitVerificationCode(value);
      // Verified: the bootstrap has finished and the app replaces this screen.
      if (result.status === 'verified') return;
      const next = verifyOutcome(result);
      apply(next);
      if (!next.closed) {
        setCode('');
        inputRef.current?.focus();
      }
    } catch (err: unknown) {
      setNotice(thrownNotice(err));
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  const onCodeChange = (raw: string): void => {
    const next = normalizeCode(raw);
    const completed = next.length === CODE_LENGTH && code.length < CODE_LENGTH;
    setCode(next);
    if (completed) void submit(next);
  };

  const resend = async (): Promise<void> => {
    if (resending || cooldownLeft > 0 || resendBlocked) return;
    setResending(true);
    try {
      apply(resendOutcome(await resendVerificationCode(), maskedEmail));
    } catch (err: unknown) {
      setNotice(thrownNotice(err));
    } finally {
      setResending(false);
    }
  };

  const helperTextStyle = { fontSize: 13, color: secondaryText, lineHeight: 20 } as const;
  const linkStyle = { fontSize: 13, color: linkText, fontWeight: '600' } as const;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps='handled'
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          alignItems: 'center',
          paddingHorizontal: 24,
          paddingVertical: 32,
        }}
      >
        <View style={{ width: '100%', maxWidth: 400, alignItems: 'center', gap: 16 }}>
          <View style={{ marginBottom: 16 }}>
            <XyneLogo width={120} height={40} />
          </View>
          <ShieldCheck size={40} color={secondaryText} />
          <Text style={{ fontSize: 18, fontWeight: '600', color: primaryText }}>
            Verify this device
          </Text>
          <Text style={[helperTextStyle, { textAlign: 'center' }]}>
            Your workspace is encrypted. Enter the {CODE_LENGTH}-digit code we sent to{' '}
            <Text style={{ fontWeight: '600', color: primaryText }}>{maskedEmail}</Text> to finish
            setting up.
          </Text>

          <View style={{ width: '100%', gap: 12 }}>
            {closed ? (
              <AuthButton label='Send a new code' onPress={() => reset()} />
            ) : (
              <>
                <TextInput
                  ref={inputRef}
                  style={{
                    borderWidth: 1,
                    borderColor: notice?.tone === 'error' ? errorText : inputBorder,
                    borderRadius: 10,
                    minHeight: 48,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    fontSize: 20,
                    letterSpacing: 8,
                    textAlign: 'center',
                    color: inputText,
                    backgroundColor: inputBackground,
                  }}
                  value={code}
                  onChangeText={onCodeChange}
                  editable={!submitting}
                  placeholder={'0'.repeat(CODE_LENGTH)}
                  placeholderTextColor={placeholderText}
                  keyboardType='number-pad'
                  textContentType='oneTimeCode'
                  autoComplete='one-time-code'
                  accessibilityLabel='Verification code'
                  returnKeyType='done'
                  onSubmitEditing={() => void submit(code)}
                />
                <AuthButton
                  label={submitting ? 'Verifying…' : 'Verify'}
                  onPress={() => void submit(code)}
                  disabled={submitting}
                />
              </>
            )}
          </View>

          {notice ? (
            <Text
              accessibilityLiveRegion='polite'
              style={[
                helperTextStyle,
                { textAlign: 'center' },
                notice.tone === 'error' && { color: errorText },
              ]}
            >
              {notice.text}
            </Text>
          ) : null}

          {!closed && !resendBlocked ? (
            cooldownLeft > 0 ? (
              <Text style={helperTextStyle}>Resend code in {formatCountdown(cooldownLeft)}</Text>
            ) : (
              <Pressable
                onPress={() => void resend()}
                disabled={resending}
                style={{ paddingVertical: 4 }}
              >
                <Text style={[linkStyle, resending && { opacity: 0.65 }]}>
                  {resending ? 'Sending…' : "Didn't get it? Resend code"}
                </Text>
              </Pressable>
            )
          ) : null}

          <Pressable onPress={() => void signOut()} style={{ paddingVertical: 8 }}>
            <Text style={linkStyle}>Use another account</Text>
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
