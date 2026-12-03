import { type ReactElement } from 'react';
import { Platform } from 'react-native';
import { Droplet, Layers } from 'lucide-react-native';

import { isGlassSupported } from '@/modules/xyne-blur';
import { Switch } from '@/src/components/ui/switch';
import {
  SettingsCard,
  SettingsFootnote,
  SettingsIconTile,
  SettingsRow,
  SettingsSectionHeader,
} from '@/src/features/settings/settings-list';
import { SettingsScreen } from '@/src/features/settings/settings-screen';
import { setSetting, useSetting } from '@/src/machines/settingsMachine';
import { SUPPORTS_LIQUID_GLASS } from '@/src/utils/platform';

/** Glass is drawn by the app's own surfaces on Android and by the system's on iOS. */
const CAN_DRAW_GLASS = isGlassSupported || SUPPORTS_LIQUID_GLASS;
const GLASS_REQUIREMENT = Platform.OS === 'ios' ? 'Needs iOS 26' : 'Needs Android 13';

export default function PowerSavingScreen(): ReactElement {
  const blur = useSetting('appearance.blur');
  const liquidGlass = useSetting('appearance.liquidGlass');

  const setBlur = (next: boolean): void => setSetting('appearance.blur', next);
  const setLiquidGlass = (next: boolean): void => setSetting('appearance.liquidGlass', next);

  return (
    <SettingsScreen title='Power saving'>
      <SettingsCard>
        <SettingsSectionHeader>Effects</SettingsSectionHeader>
        <SettingsRow
          leading={<SettingsIconTile icon={Layers} color='blue' />}
          title='Blur'
          subtitle='Frosted headers, bars and menus'
          onPress={() => setBlur(!blur)}
          trailing={<Switch isSelected={blur} onSelectedChange={setBlur} />}
        />
        <SettingsRow
          leading={<SettingsIconTile icon={Droplet} color='cyan' />}
          title='Liquid glass'
          subtitle={CAN_DRAW_GLASS ? 'Glass bottom bar, buttons and menus' : GLASS_REQUIREMENT}
          {...(CAN_DRAW_GLASS ? { onPress: () => setLiquidGlass(!liquidGlass) } : null)}
          trailing={
            <Switch
              isSelected={CAN_DRAW_GLASS && liquidGlass}
              isDisabled={!CAN_DRAW_GLASS}
              onSelectedChange={setLiquidGlass}
            />
          }
        />
      </SettingsCard>
      <SettingsFootnote>
        With an effect off, surfaces are drawn in plain colour instead, which takes less work and
        battery.
      </SettingsFootnote>
    </SettingsScreen>
  );
}
