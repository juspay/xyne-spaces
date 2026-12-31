const {
  withDangerousMod,
  withEntitlementsPlist,
  withXcodeProject,
} = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');
const { getPrebuildVariant } = require('../../config/variants.cjs');

/**
 * Adds the transit key module (plugins/ios-modules/TransitKeyModule.*): the ECDH keys in the
 * Secure Enclave, one per workspace, that the encryption transit layer uses. Its Keychain items live in an
 * access group of their own, given to the main app and the notification extension, which opens
 * encrypted message previews (TransitPreview.swift). No other extension can reach them.
 */
const PLUGIN_NAME = 'with-transit-key-module-ios';

const TRANSIT_KEY_FILES = ['TransitKeyModule.swift', 'TransitKeyModule.m'];

function appName(config) {
  return config.name?.replace(/\s+/g, '') || 'lotus';
}

function transitKeyGroupSuffix() {
  return `${getPrebuildVariant().iosBundleIdentifier}.transit-key`;
}

const withTransitKeyFiles = config => {
  return withDangerousMod(config, [
    'ios',
    async config => {
      const { projectRoot, platformProjectRoot } = config.modRequest;
      const sourceDir = path.join(projectRoot, 'plugins', 'ios-modules');
      const targetDir = path.join(platformProjectRoot, appName(config));
      // Only the part after the app id prefix: the module reads the prefix at runtime, so the
      // group matches whichever team signs the build.
      const groupSuffix = transitKeyGroupSuffix();

      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }

      for (const fileName of TRANSIT_KEY_FILES) {
        const sourcePath = path.join(sourceDir, fileName);
        if (!fs.existsSync(sourcePath)) {
          throw new Error(`[${PLUGIN_NAME}] Missing source file: ${sourcePath}`);
        }
        const source = fs
          .readFileSync(sourcePath, 'utf8')
          .replace(/__TRANSIT_KEY_GROUP_SUFFIX__/g, groupSuffix);
        fs.writeFileSync(path.join(targetDir, fileName), source, 'utf8');
        console.log(`[${PLUGIN_NAME}] Copied ${fileName}`);
      }

      return config;
    },
  ]);
};

const withTransitKeyXcode = config => {
  return withXcodeProject(config, config => {
    const { modResults: project } = config;
    const name = appName(config);
    const targetUuid = project.getFirstTarget().uuid;
    const group =
      project.findPBXGroupKey({ name }) || project.getFirstProject()?.firstProject?.mainGroup;
    if (!group) {
      throw new Error(`[${PLUGIN_NAME}] Could not resolve the PBX group for native sources.`);
    }

    for (const fileName of TRANSIT_KEY_FILES) {
      const filePath = path.join(name, fileName);
      if (project.hasFile(filePath)) continue;
      project.addSourceFile(
        filePath,
        {
          target: targetUuid,
          lastKnownFileType: fileName.endsWith('.swift') ? 'sourcecode.swift' : undefined,
        },
        group,
      );
      console.log(`[${PLUGIN_NAME}] Added ${fileName} to Xcode project`);
    }

    return config;
  });
};

/**
 * The transit keys' Keychain group (withNotificationServiceIOS gives it to that extension). iOS puts items
 * saved without a group (SecureStore's, the mTLS key) in the first listed group, so the app's
 * default group stays first whatever order the plugins run in, and this one goes after it.
 */
const withTransitKeyEntitlement = config =>
  withEntitlementsPlist(config, cfg => {
    const groups = cfg.modResults['keychain-access-groups'] || [];
    const defaultGroup = `$(AppIdentifierPrefix)${getPrebuildVariant().iosBundleIdentifier}`;
    const transitKeyGroup = `$(AppIdentifierPrefix)${transitKeyGroupSuffix()}`;
    if (!groups.includes(defaultGroup)) groups.unshift(defaultGroup);
    if (!groups.includes(transitKeyGroup)) groups.push(transitKeyGroup);
    cfg.modResults['keychain-access-groups'] = groups;
    return cfg;
  });

module.exports = config => {
  config = withTransitKeyFiles(config);
  config = withTransitKeyXcode(config);
  config = withTransitKeyEntitlement(config);
  return config;
};
