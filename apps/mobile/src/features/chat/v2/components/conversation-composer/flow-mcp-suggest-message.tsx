import { memo, useCallback, useEffect, type ReactElement } from 'react';
import {
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { useCSSVariable } from 'uniwind';

import { Button } from '@/src/components/ui/button';
import { DASHBOARD_ORIGIN } from '@/src/config';
import { useAuth } from '@/src/contexts/AuthContext';
import { useMcpCatalog } from '@/src/hooks/useMcpCatalog';
import { workspaceDashboardPath } from '@/src/utils/activeWorkspace';
import type { FlowComponentLike } from '@/src/utils/flowJsonMarkdown';
import {
  createMcpSuggestViewModel,
  mcpSuggestInitials,
  type McpSuggestConnector,
  type McpSuggestViewModel,
} from '@/src/utils/flowMcpSuggestUtils';
import { showMessageToast } from '@/src/utils/toast';

import { FlowCardBody } from './flow-card';

type FlowMcpSuggestMessageProps = {
  component: FlowComponentLike;
  /** False when the sender is not an app: then the card is someone's look-alike. */
  canPressButtons: boolean;
  containerStyle?: StyleProp<ViewStyle>;
};

const ConnectorLogo = ({
  name,
  borderColor,
  muted,
}: {
  name: string;
  borderColor: string;
  muted: string;
}): ReactElement => (
  <View
    style={{
      width: 28,
      height: 28,
      borderRadius: 8,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    }}
  >
    <Text style={{ fontSize: 10, fontWeight: '600', color: muted }}>
      {mcpSuggestInitials(name)}
    </Text>
  </View>
);

const ConnectorRow = ({
  connector,
  isConnected,
  canConnect,
  borderColor,
  muted,
  onOpen,
}: {
  connector: McpSuggestConnector;
  isConnected: boolean;
  canConnect: boolean;
  borderColor: string;
  muted: string;
  onOpen: () => void;
}): ReactElement => (
  <View
    style={{
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 10,
      minWidth: 0,
    }}
  >
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={`Open ${connector.name}`}
      onPress={onOpen}
      style={{ flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 8, minWidth: 0 }}
    >
      <ConnectorLogo name={connector.name} borderColor={borderColor} muted={muted} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text className='text-sm font-medium leading-5 text-foreground' numberOfLines={1}>
          {connector.name}
        </Text>
        {connector.description ? (
          <Text className='text-xs leading-5 text-foreground' numberOfLines={2}>
            {connector.description}
          </Text>
        ) : null}
      </View>
    </Pressable>

    {isConnected ? (
      <Text className='shrink-0 px-2 py-1 text-xs font-medium leading-5 text-foreground'>
        Connected
      </Text>
    ) : (
      <Button
        label='Connect'
        variant='secondary'
        size='xs'
        disabled={!canConnect}
        onPress={onOpen}
        accessibilityLabel={`Connect ${connector.name}`}
      />
    )}
  </View>
);

const BrowseFooter = ({
  viewModel,
  borderColor,
  onBrowse,
}: {
  viewModel: McpSuggestViewModel;
  borderColor: string;
  onBrowse: () => void;
}): ReactElement => (
  <View
    style={{
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: borderColor,
    }}
  >
    <Text className='min-w-0 flex-1 text-xs leading-5 text-foreground' numberOfLines={1}>
      {viewModel.footerLabel}
    </Text>
    <Pressable accessibilityRole='button' accessibilityLabel='Browse MCPs' onPress={onBrowse}>
      <Text className='shrink-0 text-sm font-medium text-foreground'>Browse MCPs</Text>
    </Pressable>
  </View>
);

const FlowMcpSuggestMessageComponent = ({
  component,
  canPressButtons,
  containerStyle,
}: FlowMcpSuggestMessageProps): ReactElement | null => {
  const borderColor = useCSSVariable('--color-border') as string;
  const muted = useCSSVariable('--color-foreground') as string;
  const { user } = useAuth();
  const userId = user?.user_id;
  const { connectedServerIds, refetch, serverFor } = useMcpCatalog();

  const viewModel = createMcpSuggestViewModel(component);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') refetch();
    });
    return () => sub.remove();
  }, [refetch]);

  const openLibraryUrl = useCallback(
    (path: string): void => {
      // iOS shows it inside the app, which never leaves the foreground: refetch once it closes.
      const route = workspaceDashboardPath(path, '/claw/v3/mcp');
      void WebBrowser.openBrowserAsync(`${DASHBOARD_ORIGIN}${route}`)
        .then(() => refetch())
        .catch(() => showMessageToast('Could not open Xyne Spaces', 'error'));
    },
    [refetch],
  );

  if (!viewModel) return null;

  return (
    <FlowCardBody containerStyle={containerStyle} gap={0}>
      <View
        className='overflow-hidden rounded-xl border border-border bg-chat-card'
        style={{ alignSelf: 'stretch', width: '100%', minWidth: 0 }}
      >
        <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 4, gap: 4 }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingLeft: 4,
              minHeight: 24,
            }}
          >
            <Text
              className='min-w-0 flex-1 text-sm font-medium leading-5 text-foreground'
              numberOfLines={1}
            >
              {viewModel.title}
            </Text>
            {viewModel.browseAll ? (
              <View
                className='rounded-full border border-border px-2 py-0.5'
                style={{ flexShrink: 0 }}
              >
                <Text className='text-[11px] font-medium leading-4 text-foreground'>Personal</Text>
              </View>
            ) : null}
          </View>

          <View style={{ paddingHorizontal: 4 }}>
            {viewModel.connectors.map(connector => {
              const server = serverFor(connector.serverType);
              const isConnected = server ? connectedServerIds.has(server.id) : connector.connected;
              return (
                <ConnectorRow
                  key={connector.serverType}
                  connector={connector}
                  isConnected={isConnected}
                  canConnect={Boolean(canPressButtons && server && userId)}
                  borderColor={borderColor}
                  muted={muted}
                  onOpen={() =>
                    openLibraryUrl(`/ai/library/mcp/${encodeURIComponent(connector.serverType)}`)
                  }
                />
              );
            })}
          </View>
        </View>

        {viewModel.browseAll ? (
          <BrowseFooter
            viewModel={viewModel}
            borderColor={borderColor}
            onBrowse={() => openLibraryUrl('/ai/library?tab=mcp')}
          />
        ) : null}
      </View>
    </FlowCardBody>
  );
};

const FlowMcpSuggestMessage = memo(FlowMcpSuggestMessageComponent);
FlowMcpSuggestMessage.displayName = 'FlowMcpSuggestMessage';

export { FlowMcpSuggestMessage };
