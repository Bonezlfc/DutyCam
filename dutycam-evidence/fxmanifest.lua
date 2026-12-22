--[[
    DutyCam Evidence — evidence management for DutyCam
    Record. Review. Preserve.   ·   Bonez Workshop

    Optional companion to dutycam-core. Standalone: no roleplay framework is
    used or supported, and no third-party resource is required.
]]

fx_version 'cerulean'
game 'gta5'
lua54 'yes'

name 'dutycam-evidence'
author 'Bonez Workshop'
description 'DutyCam evidence platform — capture, review and chain of custody'
version '1.0.0'
repository 'https://github.com/Bonezlfc/Bonez-Bodycam-and-Evidence'

dutycam_api_version '1'

ui_page 'html/index.html'

-- Config and locales are SERVER-ONLY.
server_scripts {
    'config/evidence.lua',
    'locales/*.lua',
    'server/bridge.lua',
    'server/main.js',
}

client_scripts {
    'client/main.lua',
    'client/capture.lua',
}

files {
    'html/index.html',
    'html/css/*.css',
    'html/js/*.js',
    'html/js/capture/*.js',
    'html/shared/*.js',
    'html/shared/*.css',
    'html/assets/*.svg',
    'html/assets/brand/*.svg',

}

-- dutycam-core is optional at load time (evidence stays browsable without
-- it), so it is not listed as a dependency. Start it before this resource.
