/**
 * Shared quick-start guide for the optional in-game HUD widget.
 *
 * This is rendered by both the dashboard and public website keybind pages so
 * the native HUD controls and HUDModLoader menu instructions cannot drift.
 */

import React from 'react';

export type HudKeybindGuideVariant = 'dashboard' | 'public';

export const ZFE_MODDER_GUIDE_URL = 'https://www.nexusmods.com/fallout76/articles/255';
export const XSCAL_INPUT_ARTICLE_URL = 'https://www.nexusmods.com/fallout76/articles/268';
export const XSCAL_FRAMEGEN_MOD_URL = 'https://www.nexusmods.com/fallout76/mods/4256';

export interface HudKeybindRow {
  key: string;
  config: string;
  description: string;
}

export const HUD_KEYBIND_ROWS: HudKeybindRow[] = [
  {
    key: 'Insert',
    config: 'openKey=INSERT',
    description: 'Open the HUD chat input and start typing. FCM synchronizes this value to ZFE after discovery; xScal polls it directly.',
  },
  { key: 'Enter', config: 'native game input', description: 'Send the message.' },
  { key: 'F8 (configurable)', config: 'activateLinkKey=F8', description: 'Open the selected row’s first validated link. This action is active only after Open Chat owns the editor and a link row is selected.' },
  { key: 'Escape', config: 'native game input', description: 'Cancel typing and close the input.' },
  { key: 'Arrow Up / Down', config: 'scrollUpKey=Up / scrollDownKey=Down', description: 'Scroll the HUD feed up or down. Arrow/Cursor/Dpad aliases match the defaults; change either setting to rebind it. Ignored until Insert opens a typing session.' },
  { key: 'Optional newest key', config: 'scrollBottomKey= (unset)', description: 'Jump to the newest HUD messages after you opt in with Home, End, F12, or a forwarded HUD action. The packaged default is unbound.' },
  { key: 'Page Down', config: 'channelNextKey=NextPage', description: 'Switch to the next stop: Fallout 76 channels, then GUILD CHAT, ROSTER, SETTINGS and DIRECTORY, then PM (same order as the overlay).' },
  { key: 'Page Up', config: 'channelPrevKey=PrevPage', description: 'Switch to the previous stop in the same order.' },
  { key: 'Delete', config: 'hideKey=DELETE', description: 'Hide the HUD while the editor is closed. Leave the value blank to unbind it.' },
  { key: '/hide', config: 'slash command', description: 'Hide the HUD feed. Press Insert to restore it.' },
  { key: 'F11', config: 'HUDModLoader menu', description: 'Open or close the HUDModLoader menu.' },
];

export const HUD_CHANNEL_COMMANDS = ['/g', '/t', '/e', '/i', '/r', '/s'] as const;

interface HudKeybindGuideProps {
  variant?: HudKeybindGuideVariant;
}

export default function HudKeybindGuide({ variant = 'dashboard' }: HudKeybindGuideProps) {
  const isPublic = variant === 'public';
  const gold = isPublic ? '#C8A840' : undefined;
  const dim = isPublic ? 'rgba(200,168,64,0.65)' : 'var(--text-secondary)';
  const muted = isPublic ? 'rgba(200,168,64,0.4)' : 'var(--text-muted, #666)';
  const border = isPublic ? 'rgba(200,168,64,0.18)' : 'rgba(212,176,64,0.12)';
  const headerBorder = isPublic ? 'rgba(200,168,64,0.3)' : 'rgba(212,176,64,0.25)';
  const codeBackground = isPublic ? 'rgba(200,168,64,0.08)' : 'rgba(212,176,64,0.08)';
  const codeStyle: React.CSSProperties = {
    background: codeBackground,
    border: `1px solid ${border}`,
    borderRadius: '4px',
    padding: '2px 6px',
    fontFamily: 'Courier New, monospace',
    fontSize: isPublic ? '13px' : '12px',
  };
  const sectionStyle: React.CSSProperties = isPublic
    ? { fontSize: '15px', color: dim, margin: '24px 0 10px', letterSpacing: '2px', fontWeight: 'bold' }
    : { fontSize: '13px', color: dim, marginTop: '28px', marginBottom: '12px', letterSpacing: '1px' };
  const cellStyle: React.CSSProperties = {
    padding: '7px 12px',
    borderBottom: `1px solid ${border}`,
    fontSize: isPublic ? '13px' : '12px',
    verticalAlign: 'top',
  };
  const sourceLinkStyle: React.CSSProperties = { color: isPublic ? '#D8B94C' : 'var(--phosphor-color)', textDecoration: 'underline' };

  return (
    <section data-testid="hud-keybind-guide">
      <h1 style={isPublic
        ? { fontSize: '22px', fontWeight: 'bold', letterSpacing: '4px', marginBottom: '6px', textShadow: '0 0 10px rgba(200,168,64,0.4)' }
        : { fontSize: '18px', marginBottom: '4px' }}>
        IN-GAME HUD MOD
      </h1>
      <p style={{ fontSize: isPublic ? '13px' : '11px', color: muted, marginBottom: '12px' }}>
        This is the separate, optional Fallout 76 HUD-mod track. It is not an Electron overlay
        keybind and requires ZFE or xScal plus HUDModLoader. The legacy standalone HUDMenu build
        has a separate configuration and does not provide this widget’s full control set.
      </p>

      <div style={{
        background: isPublic ? 'rgba(200,168,64,0.07)' : 'rgba(212,176,64,0.06)',
        border: `1px solid ${border}`,
        borderLeft: `3px solid ${isPublic ? '#C8A840' : 'rgba(212,176,64,0.5)'}`,
        borderRadius: '4px',
        padding: '10px 14px',
        fontSize: isPublic ? '13px' : '12px',
        color: gold,
      }}>
        <strong>To chat in game:</strong> press <code style={codeStyle}>Insert</code> to open the input,
        type your message, then press <code style={codeStyle}>Enter</code> to send.
        Press <code style={codeStyle}>Escape</code> to cancel. These are HUD mod controls;
        the overlay keybind file below does not change them.
      </div>

      <p style={sectionStyle}>HUD CHANNEL SHORTCUTS</p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        In HUD 2.10.137 and newer, open chat with your configured key (Insert by default),
        type a bare channel letter, then press Enter to switch tabs without sending a message.
        For example, <code style={codeStyle}>t</code> switches to Trading and{' '}
        <code style={codeStyle}>s</code> switches to Server.
      </p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        To send to another channel without changing your current tab, add a message after its
        prefix: <code style={codeStyle}>/t looking for plans</code> sends to Trading while you
        stay on General. <code style={codeStyle}>/e event starting</code> sends to Events the
        same way. Plain messages go to the selected tab. A prefix without a message does not
        switch tabs or send anything. No setting is required.
      </p>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '12px' }}>
          <caption style={{ textAlign: 'left', color: muted, fontSize: '12px' }}>HUD channel shortcuts</caption>
          <thead>
            <tr>
              <th style={cellStyle}>CHANNEL</th>
              <th style={cellStyle}>SWITCH TAB</th>
              <th style={cellStyle}>SEND WITHOUT SWITCHING</th>
            </tr>
          </thead>
          <tbody>
            {['General', 'Trading', 'Events', 'Infests', 'Raids', 'Server'].map((channel, index) => (
              <tr key={channel}>
                <td style={cellStyle}>{channel}</td>
                <td style={cellStyle}><code style={codeStyle}>{HUD_CHANNEL_COMMANDS[index].slice(1)}</code></td>
                <td style={cellStyle}><code style={codeStyle}>{HUD_CHANNEL_COMMANDS[index]} &lt;message&gt;</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        Dot prefixes such as <code style={codeStyle}>.t message</code> also send without switching.
        Server selection and <code style={codeStyle}>/s message</code> require a confirmed current
        Server chat session. An unavailable Server message is never sent to another channel.
        Type <code style={codeStyle}>/hide</code> by itself to hide the feed.
      </p>

      <p style={sectionStyle}>PRIVATE MESSAGES</p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        In HUD 2.10.155 and newer, <code style={codeStyle}>/w &lt;name&gt; &lt;message&gt;</code> sends a
        private message to an FCM player by the name FCM shows in chat (use quotes for a name with
        spaces). <code style={codeStyle}>/re &lt;message&gt;</code> replies to your last PM partner;{' '}
        <code style={codeStyle}>/r</code> stays the Raids prefix. Received PMs appear in the PM tab
        and in General; type <code style={codeStyle}>p</code> to open the PM tab. These are the same
        conversations as overlay and website PMs, and they are never relayed to Discord or a public feed.
      </p>

      <p style={sectionStyle}>GUILD CHAT AND MAIN TABS</p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        In HUD 2.10.156 and newer, the top row has the overlay&apos;s main tabs: FALLOUT 76, GUILD and PM.
        The channel tabs show only under FALLOUT 76. Type <code style={codeStyle}>c</code> to open the
        GUILD tab; plain text typed there goes to your guild, and{' '}
        <code style={codeStyle}>/c &lt;message&gt;</code> sends to your guild from any tab. Guild messages
        also appear in General.
      </p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        Under GUILD the second row is CHAT, ROSTER, SETTINGS and DIRECTORY, like the overlay. ROSTER
        shows who is online and pending applications, SETTINGS the message of the day and recruitment,
        and DIRECTORY your invites and guilds to join. If you are not in a guild,{' '}
        <code style={codeStyle}>c</code> opens the DIRECTORY. Every guild action works with{' '}
        <code style={codeStyle}>/guild</code>, for example{' '}
        <code style={codeStyle}>/guild join &lt;TAG&gt;</code>,{' '}
        <code style={codeStyle}>/guild invite &lt;name&gt;</code> or{' '}
        <code style={codeStyle}>/guild motd &lt;text&gt;</code>; type{' '}
        <code style={codeStyle}>/guild help</code> for the full list. Up and Down scroll an open view.
      </p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        Moderators see other guilds&apos; chat in General, marked with the guild tag. Type{' '}
        <code style={codeStyle}>/guild mute &lt;TAG&gt;</code> to hide one guild,{' '}
        <code style={codeStyle}>/guild unmute &lt;TAG&gt;</code> to show it again and{' '}
        <code style={codeStyle}>/guild muted</code> to list your muted guilds.
      </p>

      <p style={sectionStyle}>INSERT OPENS CHAT AND THE DLSS MENU?</p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        The <a href={XSCAL_FRAMEGEN_MOD_URL} target="_blank" rel="noopener noreferrer" style={sourceLinkStyle}>
          xScal DLSS and FSR Framegen Plugin
        </a> also uses Insert. To give each menu its own key, close Fallout 76, set{' '}
        <code style={codeStyle}>openKey=PERIOD</code> in <code style={codeStyle}>Data/FCMChat.ini</code>,
        then restart the game. Press Period for chat and Insert for frame generation settings.
        If both menus are already open, Escape closes chat input so you can adjust the frame
        generation menu; press Escape again when finished.
      </p>

      <p style={sectionStyle}>CHAT OPENS, BUT YOU CANNOT TYPE?</p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        If Insert shows the chat feed but no editor accepts text, changing the Insert binding
        will not help. Close the F11 HUDModLoader menu and any game menu, then try Insert once.
        If it still fails, exit Fallout 76 completely and start it again. For xScal, a log line
        saying <code style={codeStyle}>xScal text session busy</code> means the native editor
        refused to open. On affected Windows installs, set{' '}
        <code style={codeStyle}>xscalInputMode=shared</code> in{' '}
        <code style={codeStyle}>Data/FCMChat.ini</code> and restart; this uses HUDModLoader’s
        keyboard editor, without controller text entry. Native xScal input worked in our
        Linux/Steam Proton test. If the failure persists, send support a new
        <code style={codeStyle}>xscal.log</code> and your installed HUD mod list so we can
        find why the editor remains unavailable.
      </p>

      <p style={sectionStyle}>ZFE OPEN-CHAT KEY</p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        ZFE starts with its native <code style={codeStyle}>OpenChatKey</code>, but FCM synchronizes
        the watcher to <code style={codeStyle}>openKey</code> in <code style={codeStyle}>Data/FCMChat.ini</code>{' '}
        after widget discovery. To use <code style={codeStyle}>DELETE</code>, set{' '}
        <code style={codeStyle}>openKey=DELETE</code> there and reload the widget or restart Fallout.
        Its native watcher recognizes{' '}
        <code style={codeStyle}>INSERT</code>, <code style={codeStyle}>DELETE</code>,{' '}
        <code style={codeStyle}>HOME</code>, <code style={codeStyle}>END</code>,{' '}
        <code style={codeStyle}>PAGE_DOWN</code>/<code style={codeStyle}>PAGEDOWN</code>/<code style={codeStyle}>PGDN</code>,{' '}
        and one letter or digit. The widget also polls other configured physical keys through
        ZFE’s numeric Input interface. Avoid Page Down if it is also your next-channel control. See the{' '}
        <a href={ZFE_MODDER_GUIDE_URL} target="_blank" rel="noopener noreferrer" style={sourceLinkStyle}>
          ZFE Modder Guide
        </a>{' '}for the extender hotkey surface.
      </p>

      <p style={sectionStyle}>xSCAL OPEN-CHAT KEY</p>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, margin: '0 0 8px', lineHeight: '1.7' }}>
        xScal has no <code style={codeStyle}>OpenChatKey</code> setting in{' '}
        <code style={codeStyle}>xscal.ini</code>. Set <code style={codeStyle}>openKey</code> in{' '}
        <code style={codeStyle}>Data/FCMChat.ini</code>; the widget maps it to xScal's documented{' '}
        <code style={codeStyle}>Input.RegisterKey</code>/<code style={codeStyle}>Input.IsKeyPressed</code>{' '}
        polling interface and keeps the named HUDMod action as a fallback. Registration does not{' '}
        suppress keyboard input from the game; xScal's documented suppression calls apply to{' '}
        gamepad buttons, so test the selected key for gameplay conflicts. All eight FCM key lines in{' '}
        <code style={codeStyle}>Data/FCMChat.ini</code> can be edited. Use names such as{' '}
        <code style={codeStyle}>PERIOD</code>, <code style={codeStyle}>COMMA</code>,{' '}
        <code style={codeStyle}>NUMPAD3</code>, and <code style={codeStyle}>F24</code>, or{' '}
        <code style={codeStyle}>VK_190</code> for a decimal Windows virtual-key code (1–254).
        Restart Fallout after editing the file. Named HUD actions remain available through{' '}
        <code style={codeStyle}>HUDMod::UserEvent</code>. Scroll-to-bottom is blank by default, and the F11{' '}
        <code style={codeStyle}>Scroll to newest</code> menu item is always available. Read the{' '}
        <a href={XSCAL_INPUT_ARTICLE_URL} target="_blank" rel="noopener noreferrer" style={sourceLinkStyle}>
          xScal Input interface (Nexus article 268)
        </a>.
      </p>

      <p style={sectionStyle}>HUD INPUT AND CHANNEL CONTROLS</p>
      <div className="table-responsive">
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: isPublic ? '13px' : '12px' }}>
          <thead>
            <tr>
              <th style={{ ...cellStyle, color: dim, borderBottom: `1px solid ${headerBorder}`, textAlign: 'left', fontWeight: 'bold' }}>Control</th>
              <th style={{ ...cellStyle, color: dim, borderBottom: `1px solid ${headerBorder}`, textAlign: 'left', fontWeight: 'bold' }}>Config / source</th>
              <th style={{ ...cellStyle, color: dim, borderBottom: `1px solid ${headerBorder}`, textAlign: 'left', fontWeight: 'bold' }}>Behavior</th>
            </tr>
          </thead>
          <tbody>
            {HUD_KEYBIND_ROWS.map(row => (
              <tr key={row.key}>
                <td style={cellStyle}><code style={codeStyle}>{row.key}</code></td>
                <td style={cellStyle}><code style={codeStyle}>{row.config}</code></td>
                <td style={{ ...cellStyle, color: gold }}>{row.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p style={sectionStyle}>HUDMODLOADER MENU</p>
      <ol style={{ fontSize: isPublic ? '12px' : '11px', lineHeight: '1.7', paddingLeft: '20px', margin: 0, color: gold }}>
        <li>Start Fallout 76 with ZFE or xScal and HUDModLoader enabled.</li>
        <li>Press <code style={codeStyle}>F11</code> to open the HUDModLoader menu.</li>
        <li>Choose <code style={codeStyle}>FCM</code> → <code style={codeStyle}>Customize...</code> to resize, move, change opacity/theme, or reset settings.</li>
        <li>After pressing <code style={codeStyle}>Insert</code>, use the configured scroll keys to review history. Choose <code style={codeStyle}>scrollBottomKey</code> if you want a keyboard shortcut for newest; the menu's <code style={codeStyle}>Scroll to newest</code> action is always available.</li>
        <li>Select a row containing a link, then press <code style={codeStyle}>activateLinkKey</code> (F8 by default). The binding is inactive until Open Chat owns the editor.</li>
        <li>Select <code style={codeStyle}>FCM</code> → <code style={codeStyle}>Customize...</code> → <code style={codeStyle}>Reset all settings</code> only when you want the packaged defaults restored.</li>
      </ol>
      <p style={{ fontSize: isPublic ? '12px' : '11px', color: muted, marginTop: '8px', marginBottom: '0' }}>
        If Insert does not open chat, verify <code style={codeStyle}>openKey</code> in
        <code style={codeStyle}>Data/FCMChat.ini</code> and reload the widget. The known
        fallback is <code style={codeStyle}>PAGE_DOWN</code> / <code style={codeStyle}>Page Down</code>.
        Use the loader reload control for live widget changes; replacing the BA2 or ZFE fragment
        requires exiting and restarting Fallout 76 so native configuration is reloaded.
      </p>
    </section>
  );
}
