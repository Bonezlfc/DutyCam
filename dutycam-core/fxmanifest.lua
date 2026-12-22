--[[
    DutyCam — body camera core
    Record. Review. Preserve.   ·   Bonez Workshop

    Standalone: no roleplay framework is used or supported. ERS and the
    Night Shifts MDT are optional, auto-detected integrations.
]]

fx_version 'cerulean'
game 'gta5'
lua54 'yes'

name 'dutycam-core'
author 'Bonez Workshop'
description 'DutyCam body camera core — Record. Review. Preserve.'
version '1.0.0'
repository 'https://github.com/Bonezlfc/Bonez-Bodycam-and-Evidence'

-- Public API version for other resources (exports / dutycam:v1:* events).
dutycam_api_version '1'

ui_page 'html/index.html'

-- Config and locales are SERVER-ONLY: clients receive a validated subset
-- through dutycam:core:init and never download these files.
server_scripts {
    'config/general.lua',
    'config/departments.lua',
    'config/profiles.lua',
    'config/recording.lua',
    'config/preferences.lua',
    'config/integrations.lua',
    'locales/*.lua',
    'server/bridge.lua',
    'server/main.js',
}

client_scripts {
    'client/main.lua',
    'client/state.lua',
    'client/audio.lua',
    'client/detectors.lua',
    'client/commands.lua',
    'client/exports.lua',
    'client/integrations/ers.lua',
}

files {
    'html/index.html',
    'html/css/*.css',
    'html/js/*.js',
    'html/shared/*.js',
    'html/shared/*.css',
    'html/sounds/*.wav',
    'html/sounds/custom/*',
    'html/assets/*.svg',
    'html/assets/brand/*.svg',
    'html/assets/logos/*',
    'html/assets/logos/custom/*',
}
