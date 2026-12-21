# Product Marketing Context

**Document version:** v2
**Last updated:** 2026-12-21

## Product Overview

**One-liner:** New singles and full albums from the artists you follow, in one Spotify playlist.

The app checks recent releases for each artist you follow. You can run a check immediately and enable weekly updates separately. Each update replaces the selection in the same public playlist. If a manual check finds no new tracks, the playlist stays unchanged.

**Category:** Spotify release tracker and playlist generator.
**Product type:** Personal, open-source web app with hosted and self-hosted options.
**Business model:** The creator shares the tool for free.

## Target Audience

Spotify listeners who have missed releases by artists they follow. The listener decides whether to connect their account.

- Check for recent releases without opening each artist’s page.
- Listen to full albums alongside singles in one playlist.
- Keep up with Friday releases without repeating the search each week.

## Problems & Pain Points

The creator noticed gaps in Spotify’s Release Radar across different kinds of releases. A listener may discover a release late or spend time checking artist pages. The time cost and emotional impact have not been measured.

## Competitive Landscape

| Alternative                                                 | Why a listener might look elsewhere                    |
| ----------------------------------------------------------- | ------------------------------------------------------ |
| Spotify’s Release Radar                                     | The creator missed releases while relying on it.       |
| Checking artist pages manually                              | The listener has to repeat the search for each artist. |
| Waiting to hear about releases from friends or social posts | A release may pass unnoticed.                          |

The last two alternatives are hypotheses. The following comparisons reflect each product’s public description. No side-by-side coverage test has been run.

| Release tracker                                              | What it emphasizes                                                                 | When to recommend Real Release Radar                                     |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [Brew.fm](https://www.brew.fm/)                              | Tracks artists found in playlists, including artists the listener does not follow. | The listener wants their Spotify follows to define the artist list.      |
| [Tracknack](https://tracknack.com/release-radar-alternative) | Tracks labels and credits and offers playlist update emails.                       | The listener wants to start with followed artists and check immediately. |
| [Radaar](https://www.radaar.app/)                            | Offers a release feed and a Friday recap by email and playlist.                    | The listener wants to check on demand or host the app themselves.        |
| [MusicButler](https://www.musicbutler.io/)                   | Helps listeners track releases through notifications.                              | The listener wants to play full albums and singles together in Spotify.  |

## Differentiation

Real Release Radar checks each followed artist’s recent releases and collects tracks from eligible releases. The listener can play full albums in the same playlist as singles.

Featured appearances are included by default. A single guest spot can bring in a whole album or compilation. Listeners who enable weekly updates can turn this option off for future checks.

The strongest case for Real Release Radar combines a free Spotify playlist, an immediate check, optional Friday updates and the option to self-host with Docker. Other tools also offer playlists. Avoid claims of exclusivity or better coverage.

Lead with the listening result on the homepage. In community posts, explain what the creator missed in Spotify’s Release Radar and link to the example playlist.

## Objections

These are likely questions to address before connection. They have not been collected from users.

| Question                           | Answer                                                                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does it cost anything?             | The creator shares Real Release Radar for free.                                                                                                                        |
| Why connect Spotify?               | The app reads your followed artists, finds its playlist, and can update the public playlist and its cover. Spotify also requests permission to read private playlists. |
| Will I lose last week’s selection? | Updates replace the previous selection. Save tracks you want to keep.                                                                                                  |

**Before connecting:** Visitors can preview the example playlist and read the permissions explanation. They must accept the [terms of use](../src/views/terms.ejs) each time they connect. Explain that the app may reuse an existing public playlist they own under the same name.

**What happens to my data?** The app stores Spotify account details, settings, followed artists and release history. It encrypts Spotify tokens in SQLite. Avoid implying that the entire database or every backup is encrypted.

**How do I leave?** Logging out clears browser session information. It leaves scheduled updates active. “Unsubscribe from playlist” stops updates and removes the account records from the app’s database. The Spotify playlist remains. Listeners who cannot unsubscribe can contact the operator through the [privacy policy](../src/views/privacy.ejs).

**What if I revoke access in Spotify?** In production, the app checks accounts with refresh tokens daily. It deletes account records when it detects an explicit revocation. An expired token or an ambiguous rejection clears the tokens but preserves the account for reconnection. Avoid promising immediate deletion.

**Poor fit:** Listeners who need a private playlist, a permanent archive, or recommendations focused on unfamiliar artists.

## Switching Dynamics

The creator’s reason for building the tool is confirmed. The other motivations are hypotheses.

- **Push:** A followed artist released music that did not appear in Release Radar.
- **Pull:** One playlist collects recent singles and full albums automatically.
- **Habit:** Checking Spotify’s existing playlist requires no additional setup.
- **Anxiety:** Connecting another app and creating a public playlist may give listeners pause.

## Customer Language

The creator described the problem in French.

> Le Release Radar de Spotify ne montre pas toutes les sorties.

No independent listener quotes are available yet. Keep the creator’s words separate from testimonials.

**Use:** “artists you follow”, “new singles and full albums”, “every Friday”, “free and open source”.

**Avoid:** “never miss a release” and “100% coverage”. Neither claim has been verified.

| Term                 | Meaning                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| Release Radar        | Spotify’s own playlist.                                                                                  |
| Real Release Radar   | This project and the playlist it creates.                                                                |
| Featured appearances | Releases where a followed artist appears on a track without necessarily receiving an album-level credit. |

## Brand Values

The creator confirmed free access. The remaining principles are proposed from existing product choices. Costs describe observable commitments.

1. **You can use it for free.** You pay no fee to Real Release Radar. The creator forgoes access fees.
2. **You can inspect the code.** The MIT license lets you use, modify, and redistribute it. The creator gives up exclusive control over redistribution.
3. **You can run your own copy.** You can host the app yourself. The project maintains Docker setup and Spotify configuration instructions.
4. **You choose when updates start.** You can check once before enabling weekly updates. The app supports separate manual and scheduled flows.

**Evidence**

1. Creator statement, 2026-12-18, recorded under Learnings.
2. [MIT license](../LICENCE).
3. [Self-hosting instructions](../README.md#self-hosting) and [Dockerfile](../Dockerfile).
4. [Playlist controls](../src/views/index.ejs) and [update logic](../src/index.ts).

## Brand Voice

Use plain English. These examples come from the [current interface](../src/views/index.ejs). Their performance has not been measured.

| Attribute  | What to do                                     | What to avoid        | Existing example                                   |
| ---------- | ---------------------------------------------- | -------------------- | -------------------------------------------------- |
| Direct     | Name the action.                               | Vague invitations.   | “Connect with Spotify”                             |
| Specific   | Say when the action happens.                   | Ambiguous timing.    | “Enable weekly updates on Fridays”                 |
| Helpful    | Let visitors see the result before connecting. | Pressure to sign in. | “View example playlist”                            |
| Reassuring | Explain what happened to the playlist.         | Empty reassurance.   | “No new tracks found. Your playlist is unchanged.” |

Keep the homepage minimal. Use one sentence for the result and one primary action, “Connect with Spotify”. Keep the permissions explanation available on demand. After connection, give “Create now” priority. For support and errors, explain the impact and next step. For directory listings, mention free access and open source.

## Proof Points

- The creator’s [example playlist](https://open.spotify.com/playlist/2wZEvRyE35ldaeh8dpDTnV) illustrates what a listener can play. Its track and save counts are not service usage metrics.
- The [token storage implementation](../src/storage.ts) and [upgrade guide](../README.md#token-encryption-and-upgrades) document the scope of token encryption. Verify deployment before making claims about the hosted instance.
- The [release search](../src/index.ts) checks followed artists and retrieves album tracks.
- The [setup guide](../README.md#get-your-first-playlist) documents manual creation and Friday updates.
- The public source and MIT license support the open-source claim.

No verified usage figures, comparative coverage results, or listener testimonials are available for public claims.

## Goals

**Primary goal:** Make the creator’s personal solution accessible to people who encounter the same problem.

**First useful outcome:** A listener creates their first playlist. Weekly updates are optional.

**Discovery:** Prioritize listeners looking for a Spotify Release Radar alternative. Candidate directories include bijou.fm for music tools, AlternativeTo for release tracker comparisons and SaaSHub for related products. Verify access for new listeners and check for existing listings before submitting.

**Current metrics:** No baseline or growth target supplied.

## Learnings

| Date       | Learning                                                                   | Evidence                                                                                                                        | Applies to                      | Status |
| ---------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| 2026-12-21 | Keep the homepage short and lead with what listeners can play.             | The creator requested a minimal, non-commercial page. The current intro names the music and the playlist.                       | Homepage and copy               | active |
| 2026-12-21 | Make the first playlist the main action and leave Friday updates optional. | The creator approved the [playlist controls](../src/views/index.ejs) so listeners can try the result before scheduling updates. | Onboarding                      | active |
| 2026-12-21 | Explain the difference between revocation and expiry.                      | The creator chose to preserve settings and history when Spotify does not clearly report revocation.                             | Privacy and support             | active |
| 2026-12-18 | Explain the missing releases problem across release types.                 | The creator reported gaps across several kinds of releases.                                                                     | Positioning and community posts | active |
| 2026-12-18 | Keep the offer free and focus on helping listeners with the same problem.  | The creator said “C'est un outil personnel que je partage gratuitement.” and confirmed the goal of accessibility.               | Messaging and goals             | active |

## Changelog

- v2 (2026-12-21) — Updated positioning, competitors, privacy answers, voice, evidence, discovery and learnings to reflect the simplified homepage and listener choices.
- v1 (2026-12-18) — Initial context based on the creator’s experience, the interface, and the repository.
