import { Folder, Search } from 'lucide-react-native';
import { useMemo, useState, type ReactElement } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar, ICON_SIZE, FONTS, TEXT_STYLE } from '@/src/design-system';
import { Tray, useTray } from '@/src/ui/tray';
import { Radio } from '@/src/ui/radio';
import { OptionRow, TrayTitle } from '@/src/ui/tray/parts';

/** Past this many, a search field above the list earns its place. */
const SEARCH_FROM_PROJECT_COUNT = 8;

type ProjectOption = { id: string; name: string };

type ProjectTrayProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: readonly ProjectOption[];
  selectedId: string | undefined;
  onSelect: (projectId: string) => void;
};

/** Which project the channel goes in: a single choice, closing on the pick. */
export function ProjectTray({
  open,
  onOpenChange,
  projects,
  selectedId,
  onSelect,
}: ProjectTrayProps): ReactElement {
  return (
    <Tray.Root open={open} onOpenChange={onOpenChange}>
      <Tray.Content>
        {/* Mounted per open, so the search starts empty each time. */}
        {open ? (
          <ProjectTrayView projects={projects} selectedId={selectedId} onSelect={onSelect} />
        ) : null}
      </Tray.Content>
    </Tray.Root>
  );
}

function ProjectTrayView({
  projects,
  selectedId,
  onSelect,
}: Omit<ProjectTrayProps, 'open' | 'onOpenChange'>): ReactElement {
  const { close } = useTray();
  const [query, setQuery] = useState('');
  const muted = useCSSVariable(cssVar('muted')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle.length === 0
      ? projects
      : projects.filter(project => project.name.toLowerCase().includes(needle));
  }, [projects, query]);

  return (
    <View className='px-3 pt-5 pb-2' style={styles.shrink}>
      <TrayTitle>Project</TrayTitle>

      {projects.length > SEARCH_FROM_PROJECT_COUNT ? (
        <View
          className='mx-3 mb-2 flex-row items-center rounded-full bg-spaces-surface px-3.5'
          style={styles.search}
        >
          <Search size={ICON_SIZE.sm} color={muted} strokeWidth={2} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder='Search projects'
            placeholderTextColor={muted}
            selectionColor={accent}
            cursorColor={accent}
            autoCorrect={false}
            accessibilityLabel='Search projects'
            style={[styles.searchInput, { color: foreground }]}
          />
        </View>
      ) : null}

      <ScrollView
        bounces={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
        style={styles.shrink}
      >
        {shown.map(project => (
          <OptionRow
            key={project.id}
            label={project.name}
            highlighted={project.id === selectedId}
            leading={<Folder size={ICON_SIZE.md} color={muted} strokeWidth={1.8} />}
            trailing={<Radio checked={project.id === selectedId} />}
            onPress={() => {
              onSelect(project.id);
              close();
            }}
          />
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  shrink: {
    flexShrink: 1,
  },
  search: {
    height: 40,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    ...TEXT_STYLE.body,
    fontFamily: FONTS.normal,
    paddingVertical: 0,
  },
});
