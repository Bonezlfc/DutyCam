--[[
    DutyCam · legacy export helper (one-time, read-only)

    FiveM keeps each resource's KVP private, so DutyCam cannot read the old
    bonez-bodycam_evidence clip list directly. This helper runs INSIDE the
    legacy resource and writes the list to a JSON file DutyCam can import.

    1. Copy this file into the bonez-bodycam_evidence folder.
    2. Add this line to bonez-bodycam_evidence/fxmanifest.lua:
           server_script 'legacy_export.lua'
    3. `ensure bonez-bodycam_evidence`, then run in the server console:
           dutycam_legacy_export
    4. Run `dutycamevidence import-legacy` (DutyCam evidence console command).
    5. Remove the line from step 2 and stop the legacy resource.

    It reads the legacy KVP entries (bce_clip_*) and, when oxmysql is running,
    the bodycam_evidence table. It changes nothing.
]]

RegisterCommand('dutycam_legacy_export', function(src)
    if src ~= 0 then return end

    local clips, seen = {}, {}
    local function add(clip, from)
        if type(clip) == 'table' and clip.clipId and not seen[clip.clipId] then
            seen[clip.clipId] = true
            clip._from = from
            clips[#clips + 1] = clip
        end
    end

    local handle = StartFindKvp('bce_clip_')
    if handle ~= -1 then
        local key
        repeat
            key = FindKvp(handle)
            if key then
                local ok, clip = pcall(json.decode, GetResourceKvpString(key) or '')
                if ok then add(clip, 'kvp') end
            end
        until not key
        EndFindKvp(handle)
    end

    local function finish()
        local file = 'dutycam_legacy_export.json'
        local body = json.encode({ v = 1, exportedAt = os.time(), resource = GetCurrentResourceName(), clips = clips })
        local saved = SaveResourceFile(GetCurrentResourceName(), file, body, -1)
        if saved then
            print(('[DutyCam export] Wrote %d clip(s) to %s/%s'):format(#clips, GetCurrentResourceName(), file))
        else
            print('[DutyCam export] Could not write the export file (check folder permissions).')
        end
    end

    if GetResourceState('oxmysql') == 'started' then
        exports.oxmysql:execute('SELECT * FROM bodycam_evidence', {}, function(rows)
            for _, row in ipairs(rows or {}) do add(row, 'mysql') end
            finish()
        end)
    else
        finish()
    end
end, true)
