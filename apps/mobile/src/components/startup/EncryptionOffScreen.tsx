import type { ReactElement } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { ShieldAlert } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';
import { XyneLogo } from '@/src/assets/icons/XyneLogo';
import { AuthButton } from '@/src/components/auth/auth-button';
import { useAuth } from '@/src/contexts/AuthContext';

/**
 * Shown in place of the app when the server turns off an encryption this phone has used in the
 * workspace: nothing is sent or synced until the member agrees (EncryptionBootstrapProvider).
 */
export function EncryptionOffScreen({ onContinue }: { onContinue: () => void }): ReactElement {
  const { signOut } = useAuth();
  const background = useCSSVariable('--color-auth-background') as string;
  const primaryText = useCSSVariable('--color-auth-primary-text') as string;
  const secondaryText = useCSSVariable('--color-auth-secondary-text') as string;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: background }}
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
        <ShieldAlert size={40} color={secondaryText} />
        <Text style={{ fontSize: 18, fontWeight: '600', color: primaryText }}>
          Encryption was turned off
        </Text>
        <Text style={{ fontSize: 13, color: secondaryText, lineHeight: 20, textAlign: 'center' }}>
          This workspace no longer encrypts what you send and receive. If you did not expect this,
          check with your admin before you continue.
        </Text>
        <View style={{ width: '100%', gap: 12 }}>
          <AuthButton label='Continue without encryption' onPress={onContinue} />
          <AuthButton label='Sign out' variant='secondary' onPress={() => void signOut()} />
        </View>
      </View>
    </ScrollView>
  );
}
