import { paintReservoir, paintDynamics, paintImpasto } from "../paintModifiers";
import { paintWet } from "../paintWet";
// The Phosphor icon pack: Phosphor, light weight (MIT, phosphor-icons/core), thin lines. Loaded only when the pack
// is chosen.

import i_icons from "@phosphor-icons/core/assets/light/sticker-light.svg?raw";
import i_channel_chat from "@phosphor-icons/core/assets/light/hash-light.svg?raw";
import i_channel_voice from "@phosphor-icons/core/assets/light/microphone-light.svg?raw";
import i_channel_git from "@phosphor-icons/core/assets/light/git-branch-light.svg?raw";
import i_channel_files from "@phosphor-icons/core/assets/light/folder-light.svg?raw";
import i_channel_tasks from "@phosphor-icons/core/assets/light/check-square-light.svg?raw";
import i_channel_design from "@phosphor-icons/core/assets/light/shapes-light.svg?raw";
import i_design_pen from "@phosphor-icons/core/assets/light/pen-nib-light.svg?raw";
import i_channel_docs from "@phosphor-icons/core/assets/light/book-open-light.svg?raw";
import i_docs_page from "@phosphor-icons/core/assets/light/file-text-light.svg?raw";
import i_channel_code from "@phosphor-icons/core/assets/light/code-light.svg?raw";
import i_code_file from "@phosphor-icons/core/assets/light/file-code-light.svg?raw";
import i_docs_preview from "@phosphor-icons/core/assets/light/eye-light.svg?raw";
import i_docs_edit from "@phosphor-icons/core/assets/light/pencil-simple-light.svg?raw";
import i_docs_split from "@phosphor-icons/core/assets/light/columns-light.svg?raw";
import i_channel_stats from "@phosphor-icons/core/assets/light/chart-bar-light.svg?raw";
import i_channel_table from "@phosphor-icons/core/assets/light/table-light.svg?raw";
import i_channel_artboard from "@phosphor-icons/core/assets/light/images-light.svg?raw";
import i_channel_other from "@phosphor-icons/core/assets/light/file-light.svg?raw";
import i_settings from "@phosphor-icons/core/assets/light/gear-light.svg?raw";
import i_search from "@phosphor-icons/core/assets/light/magnifying-glass-light.svg?raw";
import i_add from "@phosphor-icons/core/assets/light/plus-light.svg?raw";
import i_expanded from "@phosphor-icons/core/assets/light/caret-down-light.svg?raw";
import i_collapsed from "@phosphor-icons/core/assets/light/caret-right-light.svg?raw";
import i_back from "@phosphor-icons/core/assets/light/caret-left-light.svg?raw";
import i_profile from "@phosphor-icons/core/assets/light/user-circle-light.svg?raw";
import i_sign_out from "@phosphor-icons/core/assets/light/sign-out-light.svg?raw";
import i_volume from "@phosphor-icons/core/assets/light/speaker-high-light.svg?raw";
import i_speaker from "@phosphor-icons/core/assets/light/speaker-simple-high-light.svg?raw";
import i_volume_off from "@phosphor-icons/core/assets/light/speaker-slash-light.svg?raw";
import i_admin from "@phosphor-icons/core/assets/light/wrench-light.svg?raw";
import i_overview from "@phosphor-icons/core/assets/light/webhooks-logo-light.svg?raw";
import i_camera from "@phosphor-icons/core/assets/light/video-camera-light.svg?raw";
import i_screen_share from "@phosphor-icons/core/assets/light/monitor-arrow-up-light.svg?raw";
import i_mic_off from "@phosphor-icons/core/assets/light/microphone-slash-light.svg?raw";
import i_headset from "@phosphor-icons/core/assets/light/headphones-light.svg?raw";
import i_headset_off from "@phosphor-icons/core/assets/light/ear-slash-light.svg?raw";
import i_hang_up from "@phosphor-icons/core/assets/light/phone-disconnect-light.svg?raw";
import i_close from "@phosphor-icons/core/assets/light/x-light.svg?raw";
import i_add_reaction from "@phosphor-icons/core/assets/light/smiley-wink-light.svg?raw";
import i_bot from "@phosphor-icons/core/assets/light/robot-light.svg?raw";
import i_image from "@phosphor-icons/core/assets/light/image-light.svg?raw";
import i_star from "@phosphor-icons/core/assets/light/star-light.svg?raw";
import i_shuffle from "@phosphor-icons/core/assets/light/shuffle-light.svg?raw";
import i_box from "@phosphor-icons/core/assets/light/package-light.svg?raw";
import i_info from "@phosphor-icons/core/assets/light/info-light.svg?raw";
import i_window_minimize from "@phosphor-icons/core/assets/light/minus-light.svg?raw";
import i_window_maximize from "@phosphor-icons/core/assets/light/square-light.svg?raw";
import i_window_restore from "@phosphor-icons/core/assets/light/copy-light.svg?raw";
import i_cut from "@phosphor-icons/core/assets/light/scissors-light.svg?raw";
import i_paste from "@phosphor-icons/core/assets/light/clipboard-text-light.svg?raw";
import i_camera_off from "@phosphor-icons/core/assets/light/video-camera-slash-light.svg?raw";
import i_screen_share_stop from "@phosphor-icons/core/assets/light/monitor-light.svg?raw";
import i_fullscreen from "@phosphor-icons/core/assets/light/arrows-out-light.svg?raw";
import i_fullscreen_exit from "@phosphor-icons/core/assets/light/arrows-in-light.svg?raw";
import i_activity from "@phosphor-icons/core/assets/light/waveform-light.svg?raw";
import i_attach from "@phosphor-icons/core/assets/light/paperclip-light.svg?raw";
import i_send from "@phosphor-icons/core/assets/light/paper-plane-right-light.svg?raw";
import i_download from "@phosphor-icons/core/assets/light/download-simple-light.svg?raw";
import i_gif from "@phosphor-icons/core/assets/light/gif-light.svg?raw";
import i_photos from "@phosphor-icons/core/assets/light/images-light.svg?raw";
import i_dice from "@phosphor-icons/core/assets/light/dice-five-light.svg?raw";
import i_emoji from "@phosphor-icons/core/assets/light/smiley-light.svg?raw";
import i_git_repo from "@phosphor-icons/core/assets/light/git-merge-light.svg?raw";
import i_data_source from "@phosphor-icons/core/assets/light/database-light.svg?raw";
import i_calendar from "@phosphor-icons/core/assets/light/calendar-blank-light.svg?raw";
import i_reply from "@phosphor-icons/core/assets/light/arrow-bend-up-left-light.svg?raw";
import i_replied_to from "@phosphor-icons/core/assets/light/arrow-elbow-left-up-light.svg?raw";
import i_check from "@phosphor-icons/core/assets/light/check-light.svg?raw";
import i_menu_up from "@phosphor-icons/core/assets/light/caret-up-light.svg?raw";
import i_zoom_in from "@phosphor-icons/core/assets/light/magnifying-glass-plus-light.svg?raw";
import i_zoom_out from "@phosphor-icons/core/assets/light/magnifying-glass-minus-light.svg?raw";
import i_storage from "@phosphor-icons/core/assets/light/hard-drives-light.svg?raw";
import i_folder_add from "@phosphor-icons/core/assets/light/folder-plus-light.svg?raw";
import i_folder_up from "@phosphor-icons/core/assets/light/folder-open-light.svg?raw";
import i_folder_upload from "@phosphor-icons/core/assets/light/tray-arrow-up-light.svg?raw";
import i_refresh from "@phosphor-icons/core/assets/light/arrows-clockwise-light.svg?raw";
import i_upload from "@phosphor-icons/core/assets/light/upload-simple-light.svg?raw";
import i_delete from "@phosphor-icons/core/assets/light/trash-light.svg?raw";
import i_view_grid from "@phosphor-icons/core/assets/light/squares-four-light.svg?raw";
import i_view_list from "@phosphor-icons/core/assets/light/list-dashes-light.svg?raw";
import i_server from "@phosphor-icons/core/assets/light/hard-drives-light.svg?raw";
import i_flip from "@phosphor-icons/core/assets/light/flip-horizontal-light.svg?raw";
import i_rotate from "@phosphor-icons/core/assets/light/arrow-clockwise-light.svg?raw";
import i_flip_v from "@phosphor-icons/core/assets/light/flip-vertical-light.svg?raw";
import i_notification from "@phosphor-icons/core/assets/light/bell-light.svg?raw";
import i_grip from "@phosphor-icons/core/assets/light/dots-six-vertical-light.svg?raw";
import i_fit_all from "@phosphor-icons/core/assets/light/frame-corners-light.svg?raw";
import i_assignee from "@phosphor-icons/core/assets/light/user-light.svg?raw";
import i_tab_new from "@phosphor-icons/core/assets/light/plus-square-light.svg?raw";
import i_window_new from "@phosphor-icons/core/assets/light/app-window-light.svg?raw";
import i_format_bold from "@phosphor-icons/core/assets/light/text-b-light.svg?raw";
import i_format_italic from "@phosphor-icons/core/assets/light/text-italic-light.svg?raw";
import i_format_strike from "@phosphor-icons/core/assets/light/text-strikethrough-light.svg?raw";
import i_format_underline from "@phosphor-icons/core/assets/light/text-underline-light.svg?raw";
import i_format_list from "@phosphor-icons/core/assets/light/list-bullets-light.svg?raw";
import i_format_list_ordered from "@phosphor-icons/core/assets/light/list-numbers-light.svg?raw";
import i_format_quote from "@phosphor-icons/core/assets/light/quotes-light.svg?raw";
import i_format_code_block from "@phosphor-icons/core/assets/light/code-block-light.svg?raw";
import i_markdown from "@phosphor-icons/core/assets/light/markdown-logo-light.svg?raw";
import i_globe from "@phosphor-icons/core/assets/light/globe-light.svg?raw";
import i_news from "@phosphor-icons/core/assets/light/newspaper-light.svg?raw";
import i_science from "@phosphor-icons/core/assets/light/flask-light.svg?raw";
import i_link from "@phosphor-icons/core/assets/light/link-light.svg?raw";
import i_comment from "@phosphor-icons/core/assets/light/chat-circle-light.svg?raw";
import i_messages from "@phosphor-icons/core/assets/light/chats-light.svg?raw";
import i_tag from "@phosphor-icons/core/assets/light/tag-light.svg?raw";
import i_columns from "@phosphor-icons/core/assets/light/kanban-light.svg?raw";
import i_poll from "@phosphor-icons/core/assets/light/chart-bar-horizontal-light.svg?raw";
import i_more from "@phosphor-icons/core/assets/light/dots-three-light.svg?raw";
import i_bring_to_front from "@phosphor-icons/core/assets/light/stack-light.svg?raw";
import i_layout_grid from "@phosphor-icons/core/assets/light/layout-light.svg?raw";
import i_arrange_column from "@phosphor-icons/core/assets/light/rows-light.svg?raw";
import i_normalize_height from "@phosphor-icons/core/assets/light/arrows-vertical-light.svg?raw";
import i_normalize_width from "@phosphor-icons/core/assets/light/arrows-horizontal-light.svg?raw";
import i_normalize_size from "@phosphor-icons/core/assets/light/arrows-out-simple-light.svg?raw";
import i_sort_up from "@phosphor-icons/core/assets/light/arrow-up-light.svg?raw";
import i_sort_down from "@phosphor-icons/core/assets/light/arrow-down-light.svg?raw";
import i_undo from "@phosphor-icons/core/assets/light/arrow-counter-clockwise-light.svg?raw";
import i_history from "@phosphor-icons/core/assets/light/clock-counter-clockwise-light.svg?raw";
import i_schedule from "@phosphor-icons/core/assets/light/clock-light.svg?raw";
import i_archive from "@phosphor-icons/core/assets/light/archive-light.svg?raw";
import i_channel_bookmarks from "@phosphor-icons/core/assets/light/bookmark-simple-light.svg?raw";
import i_unarchive from "@phosphor-icons/core/assets/light/tray-arrow-up-light.svg?raw";
import i_reader from "@phosphor-icons/core/assets/light/book-open-text-light.svg?raw";
import i_open_external from "@phosphor-icons/core/assets/light/arrow-square-out-light.svg?raw";
import i_pin from "@phosphor-icons/core/assets/light/push-pin-light.svg?raw";
import i_play from "@phosphor-icons/core/assets/light/play-light.svg?raw";
import i_pause from "@phosphor-icons/core/assets/light/pause-light.svg?raw";
import i_watch_party from "@phosphor-icons/core/assets/light/popcorn-light.svg?raw";
import i_terminal from "@phosphor-icons/core/assets/light/terminal-window-light.svg?raw";
import i_stop from "@phosphor-icons/core/assets/light/stop-circle-light.svg?raw";
import i_error from "@phosphor-icons/core/assets/light/x-circle-light.svg?raw";
import i_warning from "@phosphor-icons/core/assets/light/warning-light.svg?raw";
import i_unpin from "@phosphor-icons/core/assets/light/push-pin-slash-light.svg?raw";
import i_design_move from "@phosphor-icons/core/assets/light/cursor-light.svg?raw";
import i_design_hand from "@phosphor-icons/core/assets/light/hand-light.svg?raw";
import i_design_group from "@phosphor-icons/core/assets/light/selection-all-light.svg?raw";
import i_design_ungroup from "@phosphor-icons/core/assets/light/selection-slash-light.svg?raw";
import i_design_rect from "@phosphor-icons/core/assets/light/rectangle-light.svg?raw";
import i_design_ellipse from "@phosphor-icons/core/assets/light/circle-light.svg?raw";
import i_design_line from "@phosphor-icons/core/assets/light/line-segment-light.svg?raw";
import i_design_text from "@phosphor-icons/core/assets/light/text-t-light.svg?raw";
import i_design_vector from "@phosphor-icons/core/assets/light/bezier-curve-light.svg?raw";
import i_design_pencil from "@phosphor-icons/core/assets/light/pencil-simple-line-light.svg?raw";
import i_design_bone from "@phosphor-icons/core/assets/light/bone-light.svg?raw";
import i_design_animate from "@phosphor-icons/core/assets/light/film-slate-light.svg?raw";
import i_design_opacity from "@phosphor-icons/core/assets/light/drop-light.svg?raw";
import i_design_radius from "@phosphor-icons/core/assets/light/bounding-box-light.svg?raw";
import i_design_corners_each from "@phosphor-icons/core/assets/light/selection-light.svg?raw";
import i_design_corners_cut from "@phosphor-icons/core/assets/light/octagon-light.svg?raw";
import i_design_effects from "@phosphor-icons/core/assets/light/sparkle-light.svg?raw";
import i_help from "@phosphor-icons/core/assets/light/question-light.svg?raw";
import i_keyboard from "@phosphor-icons/core/assets/light/keyboard-light.svg?raw";
import i_panel_close from "@phosphor-icons/core/assets/light/caret-line-right-light.svg?raw";
import i_panel_open from "@phosphor-icons/core/assets/light/caret-line-left-light.svg?raw";
import i_channel_paint from "@phosphor-icons/core/assets/light/paint-brush-household-light.svg?raw";
import i_paint_brush from "@phosphor-icons/core/assets/light/paint-brush-light.svg?raw";
import i_paint_eraser from "@phosphor-icons/core/assets/light/eraser-light.svg?raw";
import i_paint_bucket from "@phosphor-icons/core/assets/light/paint-bucket-light.svg?raw";
import i_paint_picker from "@phosphor-icons/core/assets/light/eyedropper-light.svg?raw";
import i_paint_layers from "@phosphor-icons/core/assets/light/stack-light.svg?raw";
import i_paint_grid from "@phosphor-icons/core/assets/light/grid-four-light.svg?raw";
import i_paint_select from "@phosphor-icons/core/assets/light/selection-light.svg?raw";
import i_paint_lasso from "@phosphor-icons/core/assets/light/lasso-light.svg?raw";
import i_paint_move from "@phosphor-icons/core/assets/light/arrows-out-cardinal-light.svg?raw";
import i_paint_blur from "@phosphor-icons/core/assets/light/drop-half-light.svg?raw";
import i_paint_sharpen from "@phosphor-icons/core/assets/light/triangle-light.svg?raw";
import i_paint_dodge from "@phosphor-icons/core/assets/light/sun-light.svg?raw";
import i_paint_burn from "@phosphor-icons/core/assets/light/moon-light.svg?raw";
import i_paint_wand from "@phosphor-icons/core/assets/light/magic-wand-light.svg?raw";
import i_quick_fix from "@phosphor-icons/core/assets/light/lightbulb-light.svg?raw";
import i_paint_clone from "@phosphor-icons/core/assets/light/stamp-light.svg?raw";
import i_paint_heal from "@phosphor-icons/core/assets/light/bandaids-light.svg?raw";
import i_paint_warp from "@phosphor-icons/core/assets/light/spiral-light.svg?raw";
import i_paint_gradient from "@phosphor-icons/core/assets/light/gradient-light.svg?raw";
import i_paint_symmetry from "@phosphor-icons/core/assets/light/flip-horizontal-light.svg?raw";
import i_paint_tiled from "@phosphor-icons/core/assets/light/grid-nine-light.svg?raw";
import i_paint_onion from "@phosphor-icons/core/assets/light/stack-simple-light.svg?raw";
import i_paint_clip from "@phosphor-icons/core/assets/light/arrow-elbow-left-down-light.svg?raw";
import i_paint_layer_mask from "@phosphor-icons/core/assets/light/intersect-light.svg?raw";
import i_paint_adjust from "@phosphor-icons/core/assets/light/sliders-horizontal-light.svg?raw";
import i_design_clip from "@phosphor-icons/core/assets/light/crop-light.svg?raw";
import i_design_palette from "@phosphor-icons/core/assets/light/palette-light.svg?raw";
import i_design_gradient from "@phosphor-icons/core/assets/light/gradient-light.svg?raw";
import i_design_detach from "@phosphor-icons/core/assets/light/link-break-light.svg?raw";
import i_design_component from "@phosphor-icons/core/assets/light/diamonds-four-light.svg?raw";
import i_design_instance from "@phosphor-icons/core/assets/light/diamond-light.svg?raw";
import i_notes from "@phosphor-icons/core/assets/light/note-pencil-light.svg?raw";
import i_menu from "@phosphor-icons/core/assets/light/list-light.svg?raw";
import i_text_top from "@phosphor-icons/core/assets/light/align-top-simple-light.svg?raw";
import i_text_middle from "@phosphor-icons/core/assets/light/align-center-vertical-simple-light.svg?raw";
import i_text_bottom from "@phosphor-icons/core/assets/light/align-bottom-simple-light.svg?raw";
import i_align_left from "@phosphor-icons/core/assets/light/align-left-light.svg?raw";
import i_align_h_center from "@phosphor-icons/core/assets/light/align-center-horizontal-light.svg?raw";
import i_align_right from "@phosphor-icons/core/assets/light/align-right-light.svg?raw";
import i_align_top from "@phosphor-icons/core/assets/light/align-top-light.svg?raw";
import i_align_v_center from "@phosphor-icons/core/assets/light/align-center-vertical-light.svg?raw";
import i_align_bottom from "@phosphor-icons/core/assets/light/align-bottom-light.svg?raw";
import i_distribute_h from "@phosphor-icons/core/assets/light/arrows-left-right-light.svg?raw";
import i_distribute_v from "@phosphor-icons/core/assets/light/arrows-down-up-light.svg?raw";
import i_text_left from "@phosphor-icons/core/assets/light/text-align-left-light.svg?raw";
import i_text_center from "@phosphor-icons/core/assets/light/text-align-center-light.svg?raw";
import i_text_right from "@phosphor-icons/core/assets/light/text-align-right-light.svg?raw";
import i_hidden from "@phosphor-icons/core/assets/light/eye-slash-light.svg?raw";
import i_lock from "@phosphor-icons/core/assets/light/lock-light.svg?raw";
import i_unlock from "@phosphor-icons/core/assets/light/lock-open-light.svg?raw";
import i_plugin from "@phosphor-icons/core/assets/light/puzzle-piece-light.svg?raw";
import i_channel_diagram from "@phosphor-icons/core/assets/light/flow-arrow-light.svg?raw";
import i_channel_socials from "@phosphor-icons/core/assets/light/megaphone-light.svg?raw";
import i_channel_objects from "@phosphor-icons/core/assets/light/cube-light.svg?raw";
import i_diagram_parallelogram from "@phosphor-icons/core/assets/light/parallelogram-light.svg?raw";
import i_diagram_cylinder from "@phosphor-icons/core/assets/light/cylinder-light.svg?raw";
import i_diagram_cloud from "@phosphor-icons/core/assets/light/cloud-light.svg?raw";
import i_diagram_note from "@phosphor-icons/core/assets/light/note-light.svg?raw";
import i_text_color from "@phosphor-icons/core/assets/light/text-a-underline-light.svg?raw";
import i_cell_background from "@phosphor-icons/core/assets/light/paint-bucket-light.svg?raw";
import i_ai_generate from "@phosphor-icons/core/assets/light/cpu-light.svg?raw";
import i_paint_mask from "@phosphor-icons/core/assets/light/mask-happy-light.svg?raw";
import i_ai_upscale from "@phosphor-icons/core/assets/light/arrows-out-light.svg?raw";

const loaded: Record<string, string> = {
  "icons": i_icons,
  "channel-chat": i_channel_chat,
  "channel-voice": i_channel_voice,
  "channel-git": i_git_repo,
  "channel-files": i_channel_files,
  "channel-tasks": i_channel_tasks,
  "channel-design": i_channel_design,
  "channel-docs": i_channel_docs,
  "docs-page": i_docs_page,
  "channel-code": i_channel_code,
  "code-file": i_code_file,
  "code-folder": i_channel_files,
  "docs-preview": i_docs_preview,
  "docs-edit": i_docs_edit,
  "docs-split": i_docs_split,
  "channel-stats": i_channel_stats,
  metrics: i_channel_stats,
  "channel-table": i_channel_table,
  "channel-artboard": i_channel_artboard,
  "channel-browser": i_globe,
  "channel-other": i_channel_other,
  "settings": i_settings,
  "search": i_search,
  "add": i_add,
  "expanded": i_expanded,
  "collapsed": i_collapsed,
  "back": i_back,
  "forward": i_collapsed,
  "profile": i_profile,
  "sign-out": i_sign_out,
  "channel-sound": i_volume,
  "channel-video": i_design_animate,
  "volume": i_volume,
  "speaker": i_speaker,
  "volume-off": i_volume_off,
  "admin": i_admin,
  "overview": i_overview,
  "camera": i_camera,
  "screen-share": i_screen_share,
  "mic": i_channel_voice,
  "mic-off": i_mic_off,
  "headset": i_headset,
  "headset-off": i_headset_off,
  "hang-up": i_hang_up,
  "close": i_close,
  "add-reaction": i_add_reaction,
  "bot": i_bot,
  "file": i_channel_other,
  "image": i_image,
  "star": i_star,
  "shuffle": i_shuffle,
  "box": i_box,
  "info": i_info,
  "window-minimize": i_window_minimize,
  "window-maximize": i_window_maximize,
  "window-restore": i_window_restore,
  "window-close": i_close,
  "camera-off": i_camera_off,
  "screen-share-stop": i_screen_share_stop,
  "fullscreen": i_fullscreen,
  "fullscreen-exit": i_fullscreen_exit,
  "activity": i_activity,
  "attach": i_attach,
  "send": i_send,
  "download": i_download,
  "emoji": i_emoji,
  "gif": i_gif,
  "photos": i_photos,
  "dice": i_dice,
  "reply": i_reply,
  "git-branch": i_channel_git,
  "data-source": i_data_source,
  "calendar": i_calendar,
  "replied-to": i_replied_to,
  "check": i_check,
  "menu-up": i_menu_up,
  "zoom-in": i_zoom_in,
  "zoom-out": i_zoom_out,
  "folder": i_channel_files,
  "storage": i_storage,
  "folder-add": i_folder_add,
  "folder-up": i_folder_up,
  "folder-upload": i_folder_upload,
  "refresh": i_refresh,
  "upload": i_upload,
  "delete": i_delete,
  "rename": i_docs_edit,
  "view-grid": i_view_grid,
  "view-list": i_view_list,
  "server": i_server,
  "flip": i_flip,
  "rotate": i_rotate,
  "flip-h": i_flip,
  "flip-v": i_flip_v,
  "grip": i_grip,
  "notification": i_notification,
  "fit-all": i_fit_all,
  "assignee": i_assignee,
  "tab-new": i_tab_new,
  "window-new": i_window_new,
  "copy": i_window_restore,
  "cut": i_cut,
  "paste": i_paste,
  "format-bold": i_format_bold,
  "format-italic": i_format_italic,
  "format-strike": i_format_strike,
  "format-underline": i_format_underline,
  "format-code": i_channel_code,
  "format-list": i_format_list,
  "format-list-ordered": i_format_list_ordered,
  "format-quote": i_format_quote,
  "format-code-block": i_format_code_block,
  "markdown": i_markdown,
  "link": i_link,
  "globe": i_globe,
  "news": i_news,
  "science": i_science,
  "comment": i_comment,
  "messages": i_messages,
  "tag": i_tag,
  "columns": i_columns,
  "poll": i_poll,
  "more": i_more,
  "bring-to-front": i_bring_to_front,
  "layout-grid": i_layout_grid,
  "arrange-row": i_docs_split,
  "arrange-column": i_arrange_column,
  "normalize-height": i_normalize_height,
  "normalize-width": i_normalize_width,
  "normalize-size": i_normalize_size,
  "sort-up": i_sort_up,
  "sort-down": i_sort_down,
  "undo": i_undo,
  "redo": i_rotate,
  "history": i_history,
  "schedule": i_schedule,
  "archive": i_archive,
  "channel-bookmarks": i_channel_bookmarks,
  "unarchive": i_unarchive,
  "reader": i_reader,
  "open-external": i_open_external,
  "pin": i_pin,
  "play": i_play,
  "pause": i_pause,
  "watch-party": i_watch_party,
  "terminal": i_terminal,
  "stop": i_stop,
  "error": i_error,
  "warning": i_warning,
  "unpin": i_unpin,
  "design-move": i_design_move,
  "design-hand": i_design_hand,
  "take-control": i_design_hand,
  "design-frame": i_fit_all,
  "design-group": i_design_group,
  "design-ungroup": i_design_ungroup,
  "design-rect": i_design_rect,
  "design-ellipse": i_design_ellipse,
  "design-line": i_design_line,
  "design-text": i_design_text,
  "design-vector": i_design_vector,
  "design-pen": i_design_pen,
  "design-pencil": i_design_pencil,
  "design-bone": i_design_bone,
  "design-animate": i_design_animate,
  "design-opacity": i_design_opacity,
  "design-radius": i_design_radius,
  "design-corners-each": i_design_corners_each,
  "design-corners-cut": i_design_corners_cut,
  "design-effects": i_design_effects,
  "help": i_help,
  "keyboard": i_keyboard,
  "panel-close": i_panel_close,
  "panel-open": i_panel_open,
  "channel-paint": i_channel_paint,
  "paint-brush": i_paint_brush,
  "paint-eraser": i_paint_eraser,
  "paint-bucket": i_paint_bucket,
  "paint-picker": i_paint_picker,
  "paint-layers": i_paint_layers,
  "paint-grid": i_paint_grid,
  "paint-select": i_paint_select,
  "paint-lasso": i_paint_lasso,
  "paint-move": i_paint_move,
  "paint-smudge": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v9.5a4 4 0 0 0 8 0V2"/><path d="M10.5 11a1.5 1.5 0 0 1 3 0"/><path d="M19 14c1.5 4-2 5-6 5s-5-1-10-1"/><path d="M14 22c-3 0-5-.5-8-.5"/></svg>',
  "paint-wet": paintWet,
  "paint-reservoir": paintReservoir,
  "paint-dynamics": paintDynamics,
  "paint-impasto": paintImpasto,
  "paint-blur": i_paint_blur,
  "paint-sharpen": i_paint_sharpen,
  "paint-dodge": i_paint_dodge,
  "paint-burn": i_paint_burn,
  "paint-wand": i_paint_wand,
  "quick-fix": i_quick_fix,
  "paint-clone": i_paint_clone,
  "paint-heal": i_paint_heal,
  "paint-warp": i_paint_warp,
  "paint-gradient": i_paint_gradient,
  "paint-symmetry": i_paint_symmetry,
  "paint-tiled": i_paint_tiled,
  "paint-onion": i_paint_onion,
  "paint-clip": i_paint_clip,
  "paint-layer-mask": i_paint_layer_mask,
  "paint-adjust": i_paint_adjust,
  "ai-generate": i_ai_generate,
  "paint-mask": i_paint_mask,
  "ai-upscale": i_ai_upscale,
  "design-clip": i_design_clip,
  "design-auto-width": i_normalize_width,
  "design-auto-height": i_normalize_height,
  "design-fixed-size": i_fit_all,
  "design-palette": i_design_palette,
  "design-gradient": i_design_gradient,
  "design-detach": i_design_detach,
  "design-component": i_design_component,
  "design-instance": i_design_instance,
  notes: i_notes,
  menu: i_menu,
  "text-top": i_text_top,
  "text-middle": i_text_middle,
  "text-bottom": i_text_bottom,
  "align-left": i_align_left,
  "align-h-center": i_align_h_center,
  "align-right": i_align_right,
  "align-top": i_align_top,
  "align-v-center": i_align_v_center,
  "align-bottom": i_align_bottom,
  "distribute-h": i_distribute_h,
  "distribute-v": i_distribute_v,
  "text-left": i_text_left,
  "text-center": i_text_center,
  "text-right": i_text_right,
  "visible": i_docs_preview,
  "hidden": i_hidden,
  "lock": i_lock,
  "unlock": i_unlock,
  "remove": i_window_minimize,
  "plugin": i_plugin,
  "channel-diagram": i_channel_diagram,
  "channel-objects": i_channel_objects,
  "channel-socials": i_channel_socials,
  "diagram-rect": i_design_rect,
  "diagram-rounded": i_window_maximize,
  "diagram-ellipse": i_design_ellipse,
  "diagram-diamond": i_design_instance,
  "diagram-parallelogram": i_diagram_parallelogram,
  "diagram-cylinder": i_diagram_cylinder,
  "diagram-document": i_docs_page,
  "diagram-actor": i_assignee,
  "diagram-cloud": i_diagram_cloud,
  "diagram-note": i_diagram_note,
  "diagram-container": i_design_radius,
  "diagram-swimlane": i_docs_split,
  "text-color": i_text_color,
  "cell-background": i_cell_background,
};

// Phosphor's carets fill their box; small arrows (category toggles, back/forward) get room around them.
const smaller = new Set(["expanded", "collapsed", "back", "forward", "menu-up"]);
const padded = (svg: string) => svg.replace(/viewBox="0 0 256 256"/, 'viewBox="-56 -56 368 368"');

export const icons: Record<string, string> = Object.fromEntries(
  Object.entries(loaded).map(([name, svg]) => [name, smaller.has(name) ? padded(svg) : svg]),
);
