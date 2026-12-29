import { paintReservoir, paintDynamics, paintImpasto } from "../paintModifiers";
import { paintWet } from "../paintWet";
// The Sharp icon pack: Material Symbols, sharp style (Apache 2.0, google/material-design-icons). Generated from
// the icon names in theme/icons.tsx; loaded only when the pack is chosen.

import i_icons from "@material-symbols/svg-400/sharp/emoji_symbols.svg?raw";
import i_channel_chat from "@material-symbols/svg-400/sharp/tag.svg?raw";
import i_channel_voice from "@material-symbols/svg-400/sharp/mic.svg?raw";
import i_channel_git from "@material-symbols/svg-400/sharp/account_tree.svg?raw";
import i_channel_files from "@material-symbols/svg-400/sharp/folder.svg?raw";
import i_channel_tasks from "@material-symbols/svg-400/sharp/check_box.svg?raw";
import i_channel_design from "@material-symbols/svg-400/sharp/design_services.svg?raw";
import i_channel_docs from "@material-symbols/svg-400/sharp/menu_book.svg?raw";
import i_docs_page from "@material-symbols/svg-400/sharp/description.svg?raw";
import i_channel_code from "@material-symbols/svg-400/sharp/code.svg?raw";
import i_code_folder from "@material-symbols/svg-400/sharp/folder_code.svg?raw";
import i_docs_preview from "@material-symbols/svg-400/sharp/visibility.svg?raw";
import i_docs_edit from "@material-symbols/svg-400/sharp/edit.svg?raw";
import i_docs_split from "@material-symbols/svg-400/sharp/view_column_2.svg?raw";
import i_channel_stats from "@material-symbols/svg-400/sharp/bar_chart.svg?raw";
import i_channel_table from "@material-symbols/svg-400/sharp/table.svg?raw";
import i_channel_artboard from "@material-symbols/svg-400/sharp/photo_library.svg?raw";
import i_channel_other from "@material-symbols/svg-400/sharp/draft.svg?raw";
import i_settings from "@material-symbols/svg-400/sharp/settings.svg?raw";
import i_search from "@material-symbols/svg-400/sharp/search.svg?raw";
import i_add from "@material-symbols/svg-400/sharp/add.svg?raw";
import i_expanded from "@material-symbols/svg-400/sharp/keyboard_arrow_down.svg?raw";
import i_collapsed from "@material-symbols/svg-400/sharp/chevron_right.svg?raw";
import i_back from "@material-symbols/svg-400/sharp/chevron_left.svg?raw";
import i_profile from "@material-symbols/svg-400/sharp/account_circle.svg?raw";
import i_sign_out from "@material-symbols/svg-400/sharp/logout.svg?raw";
import i_volume from "@material-symbols/svg-400/sharp/volume_up.svg?raw";
import i_speaker from "@material-symbols/svg-400/sharp/speaker.svg?raw";
import i_volume_off from "@material-symbols/svg-400/sharp/volume_off.svg?raw";
import i_admin from "@material-symbols/svg-400/sharp/build.svg?raw";
import i_overview from "@material-symbols/svg-400/sharp/webhook.svg?raw";
import i_camera from "@material-symbols/svg-400/sharp/videocam.svg?raw";
import i_screen_share from "@material-symbols/svg-400/sharp/screen_share.svg?raw";
import i_mic_off from "@material-symbols/svg-400/sharp/mic_off.svg?raw";
import i_headset from "@material-symbols/svg-400/sharp/headphones.svg?raw";
import i_headset_off from "@material-symbols/svg-400/sharp/headset_off.svg?raw";
import i_hang_up from "@material-symbols/svg-400/sharp/call_end.svg?raw";
import i_close from "@material-symbols/svg-400/sharp/close.svg?raw";
import i_add_reaction from "@material-symbols/svg-400/sharp/add_reaction.svg?raw";
import i_bot from "@material-symbols/svg-400/sharp/smart_toy.svg?raw";
import i_image from "@material-symbols/svg-400/sharp/image.svg?raw";
import i_star from "@material-symbols/svg-400/sharp/star.svg?raw";
import i_shuffle from "@material-symbols/svg-400/sharp/shuffle.svg?raw";
import i_box from "@material-symbols/svg-400/sharp/inventory_2.svg?raw";
import i_info from "@material-symbols/svg-400/sharp/info.svg?raw";
import i_window_minimize from "@material-symbols/svg-400/sharp/minimize.svg?raw";
import i_window_maximize from "@material-symbols/svg-400/sharp/crop_square.svg?raw";
import i_window_restore from "@material-symbols/svg-400/sharp/filter_none.svg?raw";
import i_camera_off from "@material-symbols/svg-400/sharp/videocam_off.svg?raw";
import i_screen_share_stop from "@material-symbols/svg-400/sharp/stop_screen_share.svg?raw";
import i_fullscreen from "@material-symbols/svg-400/sharp/fullscreen.svg?raw";
import i_fullscreen_exit from "@material-symbols/svg-400/sharp/fullscreen_exit.svg?raw";
import i_activity from "@material-symbols/svg-400/sharp/graphic_eq.svg?raw";
import i_attach from "@material-symbols/svg-400/sharp/attach_file.svg?raw";
import i_send from "@material-symbols/svg-400/sharp/send.svg?raw";
import i_download from "@material-symbols/svg-400/sharp/download.svg?raw";
import i_gif from "@material-symbols/svg-400/sharp/gif_box.svg?raw";
import i_photos from "@material-symbols/svg-400/sharp/image_search.svg?raw";
import i_dice from "@material-symbols/svg-400/sharp/casino.svg?raw";
import i_emoji from "@material-symbols/svg-400/sharp/mood.svg?raw";
import i_git_branch from "@material-symbols/svg-400/sharp/fork_right.svg?raw";
import i_data_source from "@material-symbols/svg-400/sharp/database.svg?raw";
import i_calendar from "@material-symbols/svg-400/sharp/calendar_month.svg?raw";
import i_reply from "@material-symbols/svg-400/sharp/reply.svg?raw";
import i_replied_to from "@material-symbols/svg-400/sharp/north_west.svg?raw";
import i_check from "@material-symbols/svg-400/sharp/check.svg?raw";
import i_menu_up from "@material-symbols/svg-400/sharp/keyboard_arrow_up.svg?raw";
import i_zoom_in from "@material-symbols/svg-400/sharp/zoom_in.svg?raw";
import i_zoom_out from "@material-symbols/svg-400/sharp/zoom_out.svg?raw";
import i_storage from "@material-symbols/svg-400/sharp/hard_drive.svg?raw";
import i_folder_add from "@material-symbols/svg-400/sharp/create_new_folder.svg?raw";
import i_folder_up from "@material-symbols/svg-400/sharp/drive_folder_upload.svg?raw";
import i_folder_upload from "@material-symbols/svg-400/sharp/drive_file_move.svg?raw";
import i_refresh from "@material-symbols/svg-400/sharp/refresh.svg?raw";
import i_upload from "@material-symbols/svg-400/sharp/upload.svg?raw";
import i_delete from "@material-symbols/svg-400/sharp/delete.svg?raw";
import i_view_grid from "@material-symbols/svg-400/sharp/grid_view.svg?raw";
import i_view_list from "@material-symbols/svg-400/sharp/view_list.svg?raw";
import i_server from "@material-symbols/svg-400/sharp/dns.svg?raw";
import i_flip from "@material-symbols/svg-400/sharp/flip.svg?raw";
import i_rotate from "@material-symbols/svg-400/sharp/rotate_right.svg?raw";
import i_notification from "@material-symbols/svg-400/sharp/notifications.svg?raw";
import i_grip from "@material-symbols/svg-400/sharp/drag_indicator.svg?raw";
import i_fit_all from "@material-symbols/svg-400/sharp/fit_screen.svg?raw";
import i_assignee from "@material-symbols/svg-400/sharp/person.svg?raw";
import i_tab_new from "@material-symbols/svg-400/sharp/add_box.svg?raw";
import i_window_new from "@material-symbols/svg-400/sharp/new_window.svg?raw";
import i_copy from "@material-symbols/svg-400/sharp/content_copy.svg?raw";
import i_cut from "@material-symbols/svg-400/sharp/content_cut.svg?raw";
import i_paste from "@material-symbols/svg-400/sharp/content_paste.svg?raw";
import i_format_bold from "@material-symbols/svg-400/sharp/format_bold.svg?raw";
import i_format_italic from "@material-symbols/svg-400/sharp/format_italic.svg?raw";
import i_format_strike from "@material-symbols/svg-400/sharp/format_strikethrough.svg?raw";
import i_format_underline from "@material-symbols/svg-400/sharp/format_underlined.svg?raw";
import i_format_list from "@material-symbols/svg-400/sharp/format_list_bulleted.svg?raw";
import i_format_list_ordered from "@material-symbols/svg-400/sharp/format_list_numbered.svg?raw";
import i_format_quote from "@material-symbols/svg-400/sharp/format_quote.svg?raw";
import i_format_code_block from "@material-symbols/svg-400/sharp/code_blocks.svg?raw";
import i_markdown from "@material-symbols/svg-400/sharp/markdown.svg?raw";
import i_globe from "@material-symbols/svg-400/sharp/public.svg?raw";
import i_news from "@material-symbols/svg-400/sharp/newspaper.svg?raw";
import i_science from "@material-symbols/svg-400/sharp/science.svg?raw";
import i_link from "@material-symbols/svg-400/sharp/link.svg?raw";
import i_comment from "@material-symbols/svg-400/sharp/chat_bubble.svg?raw";
import i_messages from "@material-symbols/svg-400/sharp/forum.svg?raw";
import i_tag from "@material-symbols/svg-400/sharp/sell.svg?raw";
import i_columns from "@material-symbols/svg-400/sharp/view_week.svg?raw";
import i_poll from "@material-symbols/svg-400/sharp/ballot.svg?raw";
import i_more from "@material-symbols/svg-400/sharp/more_horiz.svg?raw";
import i_bring_to_front from "@material-symbols/svg-400/sharp/flip_to_front.svg?raw";
import i_layout_grid from "@material-symbols/svg-400/sharp/dashboard.svg?raw";
import i_arrange_row from "@material-symbols/svg-400/sharp/view_column.svg?raw";
import i_arrange_column from "@material-symbols/svg-400/sharp/view_agenda.svg?raw";
import i_normalize_height from "@material-symbols/svg-400/sharp/height.svg?raw";
import i_normalize_width from "@material-symbols/svg-400/sharp/arrow_range.svg?raw";
import i_normalize_size from "@material-symbols/svg-400/sharp/aspect_ratio.svg?raw";
import i_sort_up from "@material-symbols/svg-400/sharp/arrow_upward.svg?raw";
import i_sort_down from "@material-symbols/svg-400/sharp/arrow_downward.svg?raw";
import i_undo from "@material-symbols/svg-400/sharp/undo.svg?raw";
import i_redo from "@material-symbols/svg-400/sharp/redo.svg?raw";
import i_history from "@material-symbols/svg-400/sharp/history.svg?raw";
import i_schedule from "@material-symbols/svg-400/sharp/schedule.svg?raw";
import i_archive from "@material-symbols/svg-400/sharp/archive.svg?raw";
import i_channel_bookmarks from "@material-symbols/svg-400/sharp/bookmarks.svg?raw";
import i_unarchive from "@material-symbols/svg-400/sharp/unarchive.svg?raw";
import i_reader from "@material-symbols/svg-400/sharp/chrome_reader_mode.svg?raw";
import i_open_external from "@material-symbols/svg-400/sharp/open_in_new.svg?raw";
import i_pin from "@material-symbols/svg-400/sharp/keep.svg?raw";
import i_play from "@material-symbols/svg-400/sharp/play_arrow.svg?raw";
import i_pause from "@material-symbols/svg-400/sharp/pause.svg?raw";
import i_watch_party from "@material-symbols/svg-400/sharp/theaters.svg?raw";
import i_terminal from "@material-symbols/svg-400/sharp/terminal.svg?raw";
import i_stop from "@material-symbols/svg-400/sharp/stop_circle.svg?raw";
import i_error from "@material-symbols/svg-400/sharp/error.svg?raw";
import i_warning from "@material-symbols/svg-400/sharp/warning.svg?raw";
import i_unpin from "@material-symbols/svg-400/sharp/keep_off.svg?raw";
import i_design_move from "@material-symbols/svg-400/sharp/arrow_selector_tool.svg?raw";
import i_design_hand from "@material-symbols/svg-400/sharp/pan_tool.svg?raw";
import i_design_frame from "@material-symbols/svg-400/sharp/crop_free.svg?raw";
import i_design_group from "@material-symbols/svg-400/sharp/select_all.svg?raw";
import i_design_ungroup from "@material-symbols/svg-400/sharp/deselect.svg?raw";
import i_design_rect from "@material-symbols/svg-400/sharp/rectangle.svg?raw";
import i_design_ellipse from "@material-symbols/svg-400/sharp/circle.svg?raw";
import i_design_line from "@material-symbols/svg-400/sharp/pen_size_2.svg?raw";
import i_design_text from "@material-symbols/svg-400/sharp/title.svg?raw";
import i_design_vector from "@material-symbols/svg-400/sharp/conversion_path.svg?raw";
import i_design_pen from "@material-symbols/svg-400/sharp/ink_pen.svg?raw";
import i_design_pencil from "@material-symbols/svg-400/sharp/stylus_pencil.svg?raw";
import i_design_bone from "@material-symbols/svg-400/sharp/skeleton.svg?raw";
import i_design_animate from "@material-symbols/svg-400/sharp/animation.svg?raw";
import i_design_opacity from "@material-symbols/svg-400/sharp/opacity.svg?raw";
import i_design_radius from "@material-symbols/svg-400/sharp/rounded_corner.svg?raw";
import i_design_corners_each from "@material-symbols/svg-400/sharp/border_style.svg?raw";
import i_design_corners_cut from "@material-symbols/svg-400/sharp/hexagon.svg?raw";
import i_design_effects from "@material-symbols/svg-400/sharp/wand_stars.svg?raw";
import i_help from "@material-symbols/svg-400/sharp/help.svg?raw";
import i_keyboard from "@material-symbols/svg-400/sharp/keyboard.svg?raw";
import i_panel_close from "@material-symbols/svg-400/sharp/right_panel_close.svg?raw";
import i_panel_open from "@material-symbols/svg-400/sharp/right_panel_open.svg?raw";
import i_channel_paint from "@material-symbols/svg-400/sharp/draw.svg?raw";
import i_paint_brush from "@material-symbols/svg-400/sharp/brush.svg?raw";
import i_paint_eraser from "@material-symbols/svg-400/sharp/ink_eraser.svg?raw";
import i_paint_bucket from "@material-symbols/svg-400/sharp/format_color_fill.svg?raw";
import i_paint_picker from "@material-symbols/svg-400/sharp/colorize.svg?raw";
import i_paint_layers from "@material-symbols/svg-400/sharp/layers.svg?raw";
import i_paint_grid from "@material-symbols/svg-400/sharp/grid_on.svg?raw";
import i_paint_select from "@material-symbols/svg-400/sharp/select.svg?raw";
import i_paint_lasso from "@material-symbols/svg-400/sharp/lasso_select.svg?raw";
import i_paint_move from "@material-symbols/svg-400/sharp/open_with.svg?raw";
import i_paint_blur from "@material-symbols/svg-400/sharp/blur_on.svg?raw";
import i_paint_sharpen from "@material-symbols/svg-400/sharp/change_history.svg?raw";
import i_paint_dodge from "@material-symbols/svg-400/sharp/light_mode.svg?raw";
import i_paint_burn from "@material-symbols/svg-400/sharp/dark_mode.svg?raw";
import i_paint_wand from "@material-symbols/svg-400/sharp/wand_stars.svg?raw";
import i_quick_fix from "@material-symbols/svg-400/sharp/lightbulb.svg?raw";
import i_paint_clone from "@material-symbols/svg-400/sharp/approval.svg?raw";
import i_paint_heal from "@material-symbols/svg-400/sharp/healing.svg?raw";
import i_paint_warp from "@material-symbols/svg-400/sharp/cyclone.svg?raw";
import i_paint_gradient from "@material-symbols/svg-400/sharp/gradient.svg?raw";
import i_paint_symmetry from "@material-symbols/svg-400/sharp/flip.svg?raw";
import i_paint_tiled from "@material-symbols/svg-400/sharp/grid_view.svg?raw";
import i_paint_onion from "@material-symbols/svg-400/sharp/animation.svg?raw";
import i_paint_clip from "@material-symbols/svg-400/sharp/subdirectory_arrow_left.svg?raw";
import i_paint_layer_mask from "@material-symbols/svg-400/sharp/vignette.svg?raw";
import i_paint_adjust from "@material-symbols/svg-400/sharp/tune.svg?raw";
import i_design_clip from "@material-symbols/svg-400/sharp/crop.svg?raw";
import i_design_auto_width from "@material-symbols/svg-400/sharp/width_full.svg?raw";
import i_design_palette from "@material-symbols/svg-400/sharp/palette.svg?raw";
import i_design_gradient from "@material-symbols/svg-400/sharp/gradient.svg?raw";
import i_design_detach from "@material-symbols/svg-400/sharp/link_off.svg?raw";
import i_design_component from "@material-symbols/svg-400/sharp/widgets.svg?raw";
import i_design_instance from "@material-symbols/svg-400/sharp/diamond.svg?raw";
import i_notes from "@material-symbols/svg-400/sharp/edit_note.svg?raw";
import i_menu from "@material-symbols/svg-400/sharp/menu.svg?raw";
import i_text_top from "@material-symbols/svg-400/sharp/vertical_align_top.svg?raw";
import i_text_middle from "@material-symbols/svg-400/sharp/vertical_align_center.svg?raw";
import i_text_bottom from "@material-symbols/svg-400/sharp/vertical_align_bottom.svg?raw";
import i_align_left from "@material-symbols/svg-400/sharp/align_horizontal_left.svg?raw";
import i_align_h_center from "@material-symbols/svg-400/sharp/align_horizontal_center.svg?raw";
import i_align_right from "@material-symbols/svg-400/sharp/align_horizontal_right.svg?raw";
import i_align_top from "@material-symbols/svg-400/sharp/align_vertical_top.svg?raw";
import i_align_v_center from "@material-symbols/svg-400/sharp/align_vertical_center.svg?raw";
import i_align_bottom from "@material-symbols/svg-400/sharp/align_vertical_bottom.svg?raw";
import i_distribute_h from "@material-symbols/svg-400/sharp/horizontal_distribute.svg?raw";
import i_distribute_v from "@material-symbols/svg-400/sharp/vertical_distribute.svg?raw";
import i_text_left from "@material-symbols/svg-400/sharp/format_align_left.svg?raw";
import i_text_center from "@material-symbols/svg-400/sharp/format_align_center.svg?raw";
import i_text_right from "@material-symbols/svg-400/sharp/format_align_right.svg?raw";
import i_hidden from "@material-symbols/svg-400/sharp/visibility_off.svg?raw";
import i_lock from "@material-symbols/svg-400/sharp/lock.svg?raw";
import i_unlock from "@material-symbols/svg-400/sharp/lock_open.svg?raw";
import i_remove from "@material-symbols/svg-400/sharp/remove.svg?raw";
import i_plugin from "@material-symbols/svg-400/sharp/extension.svg?raw";
import i_channel_diagram from "@material-symbols/svg-400/sharp/schema.svg?raw";
import i_channel_socials from "@material-symbols/svg-400/sharp/campaign.svg?raw";
import i_channel_objects from "@material-symbols/svg-400/sharp/deployed_code.svg?raw";
import i_diagram_rounded from "@material-symbols/svg-400/sharp/check_box_outline_blank.svg?raw";
import i_diagram_cylinder from "@material-symbols/svg-400/sharp/database.svg?raw";
import i_diagram_cloud from "@material-symbols/svg-400/sharp/cloud.svg?raw";
import i_diagram_note from "@material-symbols/svg-400/sharp/sticky_note_2.svg?raw";
import i_text_color from "@material-symbols/svg-400/sharp/format_color_text.svg?raw";
import i_cell_background from "@material-symbols/svg-400/sharp/format_color_fill.svg?raw";
import i_ai_generate from "@material-symbols/svg-400/sharp/memory.svg?raw";
import i_paint_mask from "@material-symbols/svg-400/sharp/domino_mask.svg?raw";
import i_ai_upscale from "@material-symbols/svg-400/sharp/high_res.svg?raw";

export const icons: Record<string, string> = {
  "icons": i_icons,
  "channel-chat": i_channel_chat,
  "channel-voice": i_channel_voice,
  "channel-git": i_channel_git,
  "channel-files": i_channel_files,
  "channel-tasks": i_channel_tasks,
  "channel-design": i_channel_design,
  "channel-docs": i_channel_docs,
  "docs-page": i_docs_page,
  "channel-code": i_channel_code,
  "code-file": i_channel_code,
  "code-folder": i_code_folder,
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
  "git-branch": i_git_branch,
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
  "grip": i_grip,
  "notification": i_notification,
  "fit-all": i_fit_all,
  "assignee": i_assignee,
  "tab-new": i_tab_new,
  "window-new": i_window_new,
  "copy": i_copy,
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
  "arrange-row": i_arrange_row,
  "arrange-column": i_arrange_column,
  "normalize-height": i_normalize_height,
  "normalize-width": i_normalize_width,
  "normalize-size": i_normalize_size,
  "sort-up": i_sort_up,
  "sort-down": i_sort_down,
  "undo": i_undo,
  "redo": i_redo,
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
  "design-frame": i_design_frame,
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
  "paint-smudge": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="butt" stroke-linejoin="miter"><path d="M8 2v9.5a4 4 0 0 0 8 0V2"/><path d="M10.5 11a1.5 1.5 0 0 1 3 0"/><path d="M19 14c1.5 4-2 5-6 5s-5-1-10-1"/><path d="M14 22c-3 0-5-.5-8-.5"/></svg>',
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
  "design-auto-width": i_design_auto_width,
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
  "remove": i_remove,
  "plugin": i_plugin,
  "channel-diagram": i_channel_diagram,
  "channel-objects": i_channel_objects,
  "channel-socials": i_channel_socials,
  "diagram-rect": i_design_rect,
  "diagram-rounded": i_diagram_rounded,
  "diagram-ellipse": i_design_ellipse,
  "diagram-diamond": i_design_instance,
  "diagram-cylinder": i_diagram_cylinder,
  "diagram-document": i_docs_page,
  "diagram-actor": i_assignee,
  "diagram-cloud": i_diagram_cloud,
  "diagram-note": i_diagram_note,
  "diagram-container": i_design_frame,
  "diagram-swimlane": i_columns,
  "text-color": i_text_color,
  "cell-background": i_cell_background,
};
