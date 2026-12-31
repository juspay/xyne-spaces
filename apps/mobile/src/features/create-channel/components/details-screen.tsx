import { useValue } from '@legendapp/state/react';
import { useNavigation, useRouter } from 'expo-router';
import { Folder, Globe, Lock } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/src/contexts/AuthContext';
import {
  SettingsCard,
  SettingsFootnote,
  SettingsIconTile,
  SettingsRow,
} from '@/src/features/settings/settings-list';
import { MembersCard, STEP_BUTTON_CLEARANCE, StepButton } from '@/src/features/people-picker';
import { SettingsScreen } from '@/src/features/settings/settings-screen';
import { ChannelService } from '@/src/services/ChannelService';
import { Radio } from '@/src/ui/radio';
import { haptics } from '@/src/utils/haptics';

import { useChannelProject } from '../hooks/use-channel-project';
import { useCreateChannel } from '../hooks/use-create-channel';
import { useHandleCheck } from '../hooks/use-handle-check';
import { useShake } from '../hooks/use-shake';
import {
  channelHandle,
  effectiveVisibility,
  type ChannelVisibility,
} from '../model/channel-fields';
import { channelPeople, createChannelDraft$ } from '../state/draft-store';
import { AboutCard } from './about-card';
import { NameCard } from './name-card';
import { ProjectTray } from './project-tray';

/** Only the push-transition event this screen listens to. */
type TransitionNavigation = {
  addListener: (
    type: 'transitionEnd',
    listener: (event: { data: { closing: boolean } }) => void,
  ) => () => void;
};

/**
 * The second step: what the channel is. Only the name has to be given —
 * the project defaults to the last one used, and whether it is private
 * follows from whether people were picked.
 */
export function DetailsScreen(): ReactElement {
  const router = useRouter();
  const navigation = useNavigation<TransitionNavigation>();
  const insets = useSafeAreaInsets();
  const { token } = useAuth();
  const service = useMemo(() => new ChannelService(token), [token]);

  const name = useValue(createChannelDraft$.name);
  const description = useValue(createChannelDraft$.description);
  const memberCount = useValue(() => channelPeople.state$.order.get().length);
  const visibilityChoice = useValue(createChannelDraft$.visibility);
  const visibility = effectiveVisibility(visibilityChoice, memberCount);
  const chooseVisibility = (next: ChannelVisibility): void => {
    createChannelDraft$.visibility.set(next);
  };

  const handle = channelHandle(name);
  const { projects, project } = useChannelProject();
  const handleStatus = useHandleCheck(service, handle, project?.id);
  const [isProjectTrayOpen, setProjectTrayOpen] = useState(false);

  const nameRef = useRef<TextInputInstance>(null);
  const descriptionRef = useRef<TextInputInstance>(null);
  const { shakeAnimatedStyle, shake } = useShake();

  // The keyboard comes up once the screen has finished sliding in, not
  // during the slide, where it would fight the transition for frames.
  useEffect(
    () =>
      navigation.addListener('transitionEnd', event => {
        if (!event.data.closing) nameRef.current?.focus();
      }),
    [navigation],
  );

  const { create, isCreating } = useCreateChannel({
    service,
    handle,
    handleStatus,
    projectId: project?.id,
    onRejectName: () => {
      void haptics.error();
      shake();
      nameRef.current?.focus();
    },
    onNeedProject: () => setProjectTrayOpen(true),
  });

  return (
    <View style={styles.fill}>
      <SettingsScreen
        title='New channel'
        contentContainerStyle={{ paddingBottom: insets.bottom + STEP_BUTTON_CLEARANCE }}
      >
        <NameCard
          inputRef={nameRef}
          name={name}
          onChangeName={next => createChannelDraft$.name.set(next)}
          onSubmit={() => descriptionRef.current?.focus()}
          handle={handle}
          status={handleStatus}
          shakeAnimatedStyle={shakeAnimatedStyle}
        />

        <AboutCard
          descriptionRef={descriptionRef}
          description={description}
          onChangeDescription={next => createChannelDraft$.description.set(next)}
        />

        <SettingsCard>
          <SettingsRow
            leading={<SettingsIconTile icon={Folder} color='purple' />}
            title='Project'
            trailing={
              <Text
                numberOfLines={1}
                className='text-body-sm font-spaces-normal text-spaces-muted'
                style={styles.value}
              >
                {project?.name ?? 'Loading…'}
              </Text>
            }
            onPress={() => setProjectTrayOpen(true)}
          />
        </SettingsCard>

        {/* Picked for them until they choose: private once people are added. */}
        <View accessibilityRole='radiogroup' accessibilityLabel='Who can see it'>
          <SettingsCard>
            <SettingsRow
              leading={<SettingsIconTile icon={Lock} color='orange' />}
              title='Private'
              subtitle='Only its members can see it'
              checked={visibility === 'PRIVATE'}
              onPress={() => chooseVisibility('PRIVATE')}
              trailing={<Radio checked={visibility === 'PRIVATE'} />}
            />
            <SettingsRow
              leading={<SettingsIconTile icon={Globe} color='blue' />}
              title='Public'
              subtitle='Anyone in the workspace can join'
              checked={visibility === 'PUBLIC'}
              onPress={() => chooseVisibility('PUBLIC')}
              trailing={<Radio checked={visibility === 'PUBLIC'} />}
            />
          </SettingsCard>
        </View>
        {visibilityChoice === null && memberCount > 0 ? (
          <SettingsFootnote>Private, since you added people to it.</SettingsFootnote>
        ) : null}

        <View style={styles.members}>
          <MembersCard selection={channelPeople} onAddPeople={() => router.back()} />
        </View>
      </SettingsScreen>

      <StepButton
        icon='done'
        accessibilityLabel='Create channel'
        busy={isCreating}
        onPress={create}
      />

      <ProjectTray
        open={isProjectTrayOpen}
        onOpenChange={setProjectTrayOpen}
        projects={projects}
        selectedId={project?.id}
        onSelect={projectId => createChannelDraft$.projectId.set(projectId)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  value: {
    maxWidth: 160,
  },
  members: {
    marginTop: 12,
  },
});
