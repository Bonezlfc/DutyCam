--[[
    DutyCam · config/integrations.lua — optional integrations

    Both integrations are OPTIONAL and auto-detected. If the resource is not
    installed or not started, DutyCam runs on its standalone systems with no
    errors. Only APIs documented by the vendor are used (see
    docs/INTEGRATIONS.md for the exact exports and events).

    ERS            Emergency Response Simulator by Nights Software (resource: night_ers)
    Night Shifts   Night Shifts MDT/CAD by Nights Software (resource: night_shifts_mdt)
]]

Config = Config or {}

Config.Integrations = {
    ers = {
        enabled  = true,
        resource = 'night_ers',
        -- Use ERS shift state as a duty source (also requires Config.Duty.sources.ers).
        dutySync = true,
        -- ERS service type → DutyCam department id (used when going on duty via ERS).
        serviceTypeDepartments = {
            police    = 'lspd',
            fire      = 'lsfd',
            ambulance = 'ems',
            tow       = 'tow',
        },
        -- Client-side reconciliation poll for state ERS has no event for
        -- (e.g. attached-to-callout changes). Adaptive: faster while on shift.
        pollOnShiftMs  = 2000,
        pollOffShiftMs = 10000,
        -- Store callout details (id/name/location when ERS provides them) on evidence.
        attachCalloutMetadata = true,
    },

    nightshifts = {
        enabled  = true,
        resource = 'night_shifts_mdt',
        dutySync = true,
        -- Night Shifts department short name (e.g. 'LSPD') → DutyCam department id.
        -- Unmapped departments fall back to departmentTypeDepartments.
        departmentMap = {
            LSPD = 'lspd', BCSO = 'bcso', SAHP = 'sahp', LSFD = 'lsfd', SAMS = 'ems',
        },
        departmentTypeDepartments = {
            police = 'lspd', ambulance = 'ems', fire = 'lsfd', tow = 'tow',
        },
        -- Night Shifts has no shift start/end event, so the server reconciles
        -- shift data on this interval (only while Night Shifts is running).
        reconcileIntervalMs = 15000,
        -- Associate recordings with the officer's active CAD call (best effort:
        -- matched by callsign against GetActiveCalls()).
        linkActiveCall = true,
        -- Night Shifts rank permission → extra DutyCam permissions. Uses the
        -- documented HasPermissionByServerId export; refreshed every
        -- reconcileIntervalMs and removed when Night Shifts stops. The example
        -- preserves the legacy 'evidence_view' rank permission.
        permissionMap = {
            evidence_view = { 'dutycam.evidence.view.department' },
        },
        -- Night Shifts adminLevel ≥ value → extra DutyCam permissions. The
        -- example keeps the legacy rule: MDT admin level 2+ may delete evidence
        -- (in DutyCam that means move to trash; restore/purge are separate).
        adminLevelMap = {
            [2] = { 'dutycam.evidence.delete' },
        },
    },
}
