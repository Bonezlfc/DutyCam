--[[
    DutyCam Evidence · config/evidence.lua
    Record. Review. Preserve. — Bonez Workshop

    Server-only. Clients never download this file: the server validates it at
    start (errors are printed with the exact setting path) and sends players
    only what their UI needs. Restart the resource after editing.

    Departments, service types, officer identity and duty all come from
    dutycam-core. This file only covers capture, storage and access.
]]

Config = Config or {}

Config.General = {
    -- Shown in the evidence platform header. Use your community name.
    communityName = 'San Andreas Emergency Services',
    -- Prefix for evidence IDs, e.g. DC-20261220-7K3QZP. 2–6 capital letters/digits.
    idPrefix = 'DC',
    locale = 'en',
}

Config.Logging = {
    level = 'info',               -- 'debug' | 'info' | 'warn' | 'error'
    showFullIdentifiers = false,  -- false shortens license/discord ids in logs
}

Config.Commands = {
    evidence = 'evidence',        -- opens the evidence platform (false = no command)
    evidenceKey = 'F9',           -- default key (players can rebind in GTA Settings → Key Bindings → FiveM)
    admin = 'dutycamevidence',    -- server console / ACE-restricted admin command
}

--[[
    Video capture
    The game view is captured in the player's game client (NUI), the overlay
    is burned in, and the video is uploaded in small chunks while recording.
    Nothing is faked: if the game view cannot be captured (black frames, e.g.
    with some upscalers), the item is stored as "capture failed" with the
    reason and all metadata.
]]
Config.Capture = {
    enabled = true,
    width = 1280,                 -- output size (the game view is scaled to this)
    height = 720,
    fps = 24,                     -- 10–30
    bitrateKbps = 2500,           -- 500–8000. ~19 MB per minute at 2500
    codecs = { 'vp9', 'vp8' },    -- first one the client supports is used
    crop = 'none',                -- 'none' | 'square' (centre 1:1 "bodycam" crop)
    burnInOverlay = true,         -- draw the officer's DutyCam overlay into the video
    chunkSeconds = 3,             -- upload interval (2–10). Smaller = less lost on a crash
    keyframeSeconds = 2,          -- seek granularity hint (supported by newer clients only)
    blackFrameCheck = true,       -- detect a black/missing game view
    blackFrameSeconds = 6,        -- black for this long from the start → capture_failed
    thumbnail = true,             -- small JPEG preview for the library
    -- Per-department mode: 'video' (default) or 'metadata' (record the
    -- session details only, no video). Keys are dutycam-core department ids.
    departmentModes = {
        -- fire = 'metadata',
    },
}

--[[
    Upload transport
    'auto'  try the server's HTTP endpoint first, fall back to the game connection
    'http'  HTTP only (fastest, needs the client to reach the server's HTTP port)
    'game'  game connection only (works everywhere, uses server bandwidth slowly)
]]
Config.Transport = {
    mode = 'auto',
    -- Leave empty to use the address players connect to. Set this when the
    -- server sits behind a proxy or you serve the HTTP endpoint over HTTPS,
    -- e.g. 'https://evidence.example.com/dutycam-evidence'.
    publicBaseUrl = '',
    -- Bandwidth for the game-connection fallback, in KB/s per player.
    gameKBps = 512,
    -- Players get a fresh upload/playback token this often (seconds).
    tokenSeconds = 900,
}

--[[
    Storage
    path = '' stores everything in dutycam-evidence/data/. A different folder
    needs `add_filesystem_permission dutycam-evidence write <folder>` (FiveM
    sandbox) — the resource checks at start and says so if it cannot write.
]]
Config.Storage = {
    path = '',
    maxFileSizeMB = 600,          -- a single recording stops uploading past this size
    quotaGB = 25,                 -- total; new video is refused (metadata kept) when full. 0 = unlimited
    officerQuotaGB = 0,           -- per officer. 0 = unlimited
    warnAtPercent = 85,           -- storage page and console warn above this
}

--[[
    Retention
    Nothing is ever deleted silently: every automatic action is written to the
    audit log. Items on legal hold are never archived, trashed or purged.
]]
Config.Retention = {
    enabled = true,
    archiveAfterDays = 30,        -- 0 = never archive automatically
    trashAfterDays = 0,           -- 0 = never move to trash automatically
    purgeTrashAfterDays = 30,     -- items in trash are purged (video + record) after this. 0 = never
    keepFlagged = true,           -- flagged items are exempt from automatic trash/purge
    checkEveryMinutes = 60,
}

--[[
    Access
    Permissions are ACE nodes (see docs/PERMISSIONS.md):
      dutycam.evidence.access            open the evidence platform
      dutycam.evidence.view.own          view your own recordings
      dutycam.evidence.view.department   view recordings of your department(s)
      dutycam.evidence.view.all          view everything
      dutycam.evidence.annotate          notes, tags and bookmarks
      dutycam.evidence.edit              title, description, incident, classification
      dutycam.evidence.export            copy summaries / share to chat
      dutycam.evidence.flag              flag items and place legal holds
      dutycam.evidence.archive           archive / unarchive
      dutycam.evidence.delete            move to trash
      dutycam.evidence.restore           restore from trash
      dutycam.evidence.purge             delete permanently
      dutycam.evidence.identifiers       see license / Discord / FiveM ids
      dutycam.evidence.audit             global audit log and integrity checks
      dutycam.evidence.storage           storage and retention dashboard
      dutycam.evidence.admin             everything above
    `dutycam.admin` (dutycam-core) also grants everything, and dutycam-core's
    Night Shifts permission mapping (config/integrations.lua) applies here.
]]
Config.Access = {
    -- Extra permissions given automatically to players who are on duty in
    -- DutyCam (like the legacy "police on shift" fallback). Use short names
    -- (the part after dutycam.evidence.). {} = none.
    onDutyGrants = { 'access', 'view.own', 'annotate', 'export' },
    -- Which departments count as "your department" for view.department:
    -- 'current' = the one you are on duty in, 'allowed' = every department
    -- you have permission for.
    departmentScope = 'allowed',
    -- Anyone with recordings of their own may open the platform and view
    -- (only) those, even off duty and without any other permission.
    ownAlwaysVisible = true,
    -- Require a reason when deleting or purging.
    requireDeleteReason = true,
}

Config.Ui = {
    pageSize = 24,                -- items per page in the library (12–96)
    allowSendToChat = true,       -- "Share to chat" button (needs export permission)
    dateFormat = 'YYYY-MM-DD',    -- 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD.MM.YYYY'
    timeFormat = '24h',           -- '24h' | '12h'
    -- Classifications offered in the viewer (id = label).
    classifications = {
        { id = 'uncategorized', label = 'Uncategorized' },
        { id = 'traffic',       label = 'Traffic stop' },
        { id = 'arrest',        label = 'Arrest' },
        { id = 'use_of_force',  label = 'Use of force' },
        { id = 'pursuit',       label = 'Pursuit' },
        { id = 'interview',     label = 'Interview' },
        { id = 'incident',      label = 'Incident' },
        { id = 'training',      label = 'Training' },
    },
}

--[[
    Import from the legacy bonez-bodycam_evidence resource (docs/MIGRATION.md)
    FiveM keeps each resource's KVP private, so the legacy clip list is first
    exported by a one-time helper (migration/legacy_export.lua) that runs
    inside the legacy resource and writes `exportFile` into its folder. Then
    `dutycamevidence import-legacy` creates metadata records (status
    "imported"). Legacy Fivemanage video links are kept as external links;
    nothing is downloaded and no hash can be computed for them.
]]
Config.Migration = {
    legacyResource = 'bonez-bodycam_evidence',
    exportFile = 'dutycam_legacy_export.json',
}
