'use client';

/**
 * The app's icons: Google's Material icons, as the MUI set drew them, but from
 * react-icons, so a page no longer pulls in MUI's core and the Emotion styling
 * engine just to show an icon.
 *
 * Each export keeps its MUI name and the props the app passes to MUI icons:
 * fontSize ("small" | "medium" | "large" | "inherit" | number), sx (fontSize and
 * color), className and style. Default sizes come from :where() classes in
 * globals.css, so Tailwind text-* and size-* classes on an icon still win.
 */
import React from 'react';
import type { IconType } from 'react-icons';

import {
  MdAccessTime,
  MdAccountBalance,
  MdAccountBalanceWallet,
  MdAccountCircle,
  MdAccountTree,
  MdAdd,
  MdAdminPanelSettings,
  MdAlternateEmail,
  MdAnalytics,
  MdApi,
  MdApproval,
  MdArchive,
  MdArrowBack,
  MdArrowDownward,
  MdArrowForward,
  MdArrowOutward,
  MdArrowUpward,
  MdArticle,
  MdAssessment,
  MdAttachFile,
  MdAttachMoney,
  MdAutoAwesome,
  MdAutoStories,
  MdAutorenew,
  MdBadge,
  MdBarChart,
  MdBlock,
  MdBookmark,
  MdBookmarkBorder,
  MdBookmarks,
  MdBrokenImage,
  MdBusiness,
  MdCalendarMonth,
  MdCalendarToday,
  MdCampaign,
  MdCancel,
  MdCardGiftcard,
  MdCategory,
  MdChatBubble,
  MdChatBubbleOutline,
  MdCheck,
  MdCheckCircle,
  MdCheckCircleOutline,
  MdChevronLeft,
  MdChevronRight,
  MdClose,
  MdClosedCaption,
  MdCloud,
  MdCloudUpload,
  MdCode,
  MdComment,
  MdComputer,
  MdContentCopy,
  MdCreditCard,
  MdDarkMode,
  MdDashboard,
  MdDelete,
  MdDeleteOutline,
  MdDeviceUnknown,
  MdDomain,
  MdDoneAll,
  MdDownload,
  MdEdit,
  MdEditNote,
  MdEmail,
  MdEmojiEmotions,
  MdEmojiEvents,
  MdError,
  MdErrorOutline,
  MdExpandMore,
  MdExtension,
  MdFacebook,
  MdFactCheck,
  MdFavorite,
  MdFavoriteBorder,
  MdFiberManualRecord,
  MdFormatBold,
  MdFormatClear,
  MdFormatItalic,
  MdFormatListBulleted,
  MdFormatListNumbered,
  MdFormatQuote,
  MdFormatUnderlined,
  MdForum,
  MdGridGoldenratio,
  MdGroup,
  MdGroups,
  MdHandshake,
  MdHealthAndSafety,
  MdHelpOutline,
  MdHistory,
  MdHistoryToggleOff,
  MdHome,
  MdHourglassEmpty,
  MdHowToReg,
  MdHub,
  MdImage,
  MdImageNotSupported,
  MdInsights,
  MdKey,
  MdLeaderboard,
  MdLightMode,
  MdLink,
  MdLocalOffer,
  MdLocationOn,
  MdLock,
  MdLogin,
  MdLogout,
  MdMail,
  MdMailOutline,
  MdManageAccounts,
  MdMarkEmailRead,
  MdMemory,
  MdMenu,
  MdMenuBook,
  MdMoreVert,
  MdMovie,
  MdMusicNote,
  MdNorthEast,
  MdNotifications,
  MdOpenInNew,
  MdOutlineAddPhotoAlternate,
  MdOutlineChatBubbleOutline,
  MdOutlineDrafts,
  MdOutlineEdit,
  MdOutlineEmojiEmotions,
  MdOutlineFavoriteBorder,
  MdOutlineFlag,
  MdOutlineGroups,
  MdOutlineImage,
  MdOutlineInfo,
  MdOutlineLightbulb,
  MdOutlineLock,
  MdOutlinePlayArrow,
  MdOutlineSend,
  MdOutlineShare,
  MdOutlineShield,
  MdOutlineThumbUp,
  MdOutlineVisibility,
  MdPalette,
  MdPause,
  MdPayment,
  MdPeople,
  MdPercent,
  MdPerson,
  MdPersonAdd,
  MdPersonAddAlt1,
  MdPersonOutline,
  MdPhone,
  MdPhotoCamera,
  MdPhotoLibrary,
  MdPlayArrow,
  MdPlayCircleFilled,
  MdPlayCircleOutline,
  MdPostAdd,
  MdPublic,
  MdPushPin,
  MdReceipt,
  MdReceiptLong,
  MdRedeem,
  MdRedo,
  MdRefresh,
  MdRepeat,
  MdRestartAlt,
  MdRocketLaunch,
  MdRotateRight,
  MdRssFeed,
  MdSave,
  MdSchedule,
  MdSearch,
  MdSearchOff,
  MdSecurity,
  MdSend,
  MdSettings,
  MdSettingsBrightness,
  MdShare,
  MdShowChart,
  MdSmartphone,
  MdSocialDistance,
  MdSpeed,
  MdStar,
  MdStarBorder,
  MdStarOutline,
  MdStorage,
  MdStorefront,
  MdSupport,
  MdSupportAgent,
  MdSwitchAccount,
  MdSync,
  MdTabletMac,
  MdTag,
  MdTerminal,
  MdTextFields,
  MdThumbUp,
  MdTimeline,
  MdTimer,
  MdTitle,
  MdToday,
  MdTranslate,
  MdTravelExplore,
  MdTrendingDown,
  MdTrendingUp,
  MdTune,
  MdUndo,
  MdUpgrade,
  MdVerified,
  MdVideoFile,
  MdVideoLibrary,
  MdVideocam,
  MdViewCarousel,
  MdVisibility,
  MdVisibilityOff,
  MdVolumeOff,
  MdVolumeUp,
  MdVpnKey,
  MdWarning,
  MdWebhook,
  MdWhatshot,
} from 'react-icons/md';
import { FaInstagram, FaLinkedin, FaXTwitter, FaYoutube } from 'react-icons/fa6';

type Sx = { fontSize?: number | string; color?: string; [key: string]: unknown };

export interface IconProps extends Omit<React.SVGProps<SVGSVGElement>, 'ref' | 'fontSize' | 'color'> {
  fontSize?: 'small' | 'medium' | 'large' | 'inherit' | number | string;
  sx?: Sx;
  color?: string;
  titleAccess?: string;
  size?: number | string;
}

export type IconComponent = React.FC<IconProps>;

const THEME_COLOURS: Record<string, string> = {
  primary: 'var(--brand)',
  'primary.main': 'var(--brand)',
  secondary: 'var(--text-muted)',
  'text.primary': 'var(--text)',
  'text.secondary': 'var(--text-muted)',
  error: 'var(--danger)',
  'error.main': 'var(--danger)',
  success: 'var(--success)',
  'success.main': 'var(--success)',
  warning: 'var(--warning)',
  'warning.main': 'var(--warning)',
  action: 'var(--text-muted)',
  disabled: 'var(--text-muted)',
  inherit: 'inherit',
};

const colour = (value?: string) => (value ? THEME_COLOURS[value] ?? value : undefined);
const length = (value: number | string) => (typeof value === 'number' ? `${value}px` : value);

function toStyle(sx: Sx): React.CSSProperties {
  const { fontSize, color, ...rest } = sx;
  const style: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined && (typeof value === 'string' || typeof value === 'number')) style[key] = value;
  }
  if (fontSize !== undefined) style.fontSize = length(fontSize);
  if (color !== undefined) style.color = colour(color);
  return style as React.CSSProperties;
}

function material(Icon: IconType, name: string): IconComponent {
  const Component: IconComponent = ({
    fontSize = 'medium',
    sx,
    style,
    className,
    color,
    titleAccess,
    size,
    ...rest
  }) => {
    const sizeClass =
      typeof fontSize === 'string' && ['small', 'medium', 'large', 'inherit'].includes(fontSize)
        ? `app-icon app-icon-${fontSize}`
        : 'app-icon';
    const inline: React.CSSProperties = {
      ...(typeof fontSize === 'number' || (typeof fontSize === 'string' && /\d/.test(fontSize))
        ? { fontSize: length(fontSize) }
        : null),
      ...(size !== undefined ? { fontSize: length(size) } : null),
      ...(color ? { color: colour(color) } : null),
      ...(sx ? toStyle(sx) : null),
      ...style,
    };
    return (
      <Icon
        size="1em"
        className={className ? `${sizeClass} ${className}` : sizeClass}
        style={inline}
        title={titleAccess}
        aria-hidden={titleAccess ? undefined : true}
        focusable="false"
        {...(rest as Record<string, unknown>)}
      />
    );
  };
  Component.displayName = `${name}Icon`;
  return Component;
}

export const AccessTime = material(MdAccessTime, 'AccessTime');
export const AccountBalance = material(MdAccountBalance, 'AccountBalance');
export const AccountBalanceWallet = material(MdAccountBalanceWallet, 'AccountBalanceWallet');
export const AccountCircle = material(MdAccountCircle, 'AccountCircle');
export const AccountTree = material(MdAccountTree, 'AccountTree');
export const Add = material(MdAdd, 'Add');
export const AddPhotoAlternateOutlined = material(MdOutlineAddPhotoAlternate, 'AddPhotoAlternateOutlined');
export const AdminPanelSettings = material(MdAdminPanelSettings, 'AdminPanelSettings');
export const AlternateEmail = material(MdAlternateEmail, 'AlternateEmail');
export const Analytics = material(MdAnalytics, 'Analytics');
export const Api = material(MdApi, 'Api');
export const Approval = material(MdApproval, 'Approval');
export const Archive = material(MdArchive, 'Archive');
export const ArrowBack = material(MdArrowBack, 'ArrowBack');
export const ArrowBackRounded = material(MdArrowBack, 'ArrowBackRounded');
export const ArrowDownward = material(MdArrowDownward, 'ArrowDownward');
export const ArrowForward = material(MdArrowForward, 'ArrowForward');
export const ArrowForwardRounded = material(MdArrowForward, 'ArrowForwardRounded');
export const ArrowOutward = material(MdArrowOutward, 'ArrowOutward');
export const ArrowUpward = material(MdArrowUpward, 'ArrowUpward');
export const Article = material(MdArticle, 'Article');
export const Assessment = material(MdAssessment, 'Assessment');
export const AttachFile = material(MdAttachFile, 'AttachFile');
export const AttachMoney = material(MdAttachMoney, 'AttachMoney');
export const AutoAwesome = material(MdAutoAwesome, 'AutoAwesome');
export const AutoStories = material(MdAutoStories, 'AutoStories');
export const Autorenew = material(MdAutorenew, 'Autorenew');
export const Badge = material(MdBadge, 'Badge');
export const BarChart = material(MdBarChart, 'BarChart');
export const Block = material(MdBlock, 'Block');
export const Bookmark = material(MdBookmark, 'Bookmark');
export const BookmarkBorder = material(MdBookmarkBorder, 'BookmarkBorder');
export const Bookmarks = material(MdBookmarks, 'Bookmarks');
export const BrokenImage = material(MdBrokenImage, 'BrokenImage');
export const Business = material(MdBusiness, 'Business');
export const CalendarMonth = material(MdCalendarMonth, 'CalendarMonth');
export const CalendarToday = material(MdCalendarToday, 'CalendarToday');
export const Campaign = material(MdCampaign, 'Campaign');
export const Cancel = material(MdCancel, 'Cancel');
export const CardGiftcard = material(MdCardGiftcard, 'CardGiftcard');
export const Category = material(MdCategory, 'Category');
export const ChatBubble = material(MdChatBubble, 'ChatBubble');
export const ChatBubbleOutline = material(MdChatBubbleOutline, 'ChatBubbleOutline');
export const ChatBubbleOutlineOutlined = material(MdOutlineChatBubbleOutline, 'ChatBubbleOutlineOutlined');
export const ChatBubbleRounded = material(MdChatBubble, 'ChatBubbleRounded');
export const Check = material(MdCheck, 'Check');
export const CheckCircle = material(MdCheckCircle, 'CheckCircle');
export const CheckCircleOutline = material(MdCheckCircleOutline, 'CheckCircleOutline');
export const CheckCircleRounded = material(MdCheckCircle, 'CheckCircleRounded');
export const ChevronLeft = material(MdChevronLeft, 'ChevronLeft');
export const ChevronRight = material(MdChevronRight, 'ChevronRight');
export const Close = material(MdClose, 'Close');
export const ClosedCaption = material(MdClosedCaption, 'ClosedCaption');
export const Cloud = material(MdCloud, 'Cloud');
export const CloudUpload = material(MdCloudUpload, 'CloudUpload');
export const Code = material(MdCode, 'Code');
export const Comment = material(MdComment, 'Comment');
export const Computer = material(MdComputer, 'Computer');
export const ContentCopy = material(MdContentCopy, 'ContentCopy');
export const CreditCard = material(MdCreditCard, 'CreditCard');
export const DarkMode = material(MdDarkMode, 'DarkMode');
export const Dashboard = material(MdDashboard, 'Dashboard');
export const Delete = material(MdDelete, 'Delete');
export const DeleteOutline = material(MdDeleteOutline, 'DeleteOutline');
export const DeviceUnknown = material(MdDeviceUnknown, 'DeviceUnknown');
export const Domain = material(MdDomain, 'Domain');
export const DoneAll = material(MdDoneAll, 'DoneAll');
export const Download = material(MdDownload, 'Download');
export const DraftsOutlined = material(MdOutlineDrafts, 'DraftsOutlined');
export const Edit = material(MdEdit, 'Edit');
export const EditNote = material(MdEditNote, 'EditNote');
export const EditOutlined = material(MdOutlineEdit, 'EditOutlined');
export const Email = material(MdEmail, 'Email');
export const EmojiEmotions = material(MdEmojiEmotions, 'EmojiEmotions');
export const EmojiEmotionsOutlined = material(MdOutlineEmojiEmotions, 'EmojiEmotionsOutlined');
export const EmojiEvents = material(MdEmojiEvents, 'EmojiEvents');
export const Error = material(MdError, 'Error');
export const ErrorOutline = material(MdErrorOutline, 'ErrorOutline');
export const ErrorOutlineRounded = material(MdErrorOutline, 'ErrorOutlineRounded');
export const ExpandMore = material(MdExpandMore, 'ExpandMore');
export const Extension = material(MdExtension, 'Extension');
export const ExtensionRounded = material(MdExtension, 'ExtensionRounded');
export const Facebook = material(MdFacebook, 'Facebook');
export const FactCheck = material(MdFactCheck, 'FactCheck');
export const Favorite = material(MdFavorite, 'Favorite');
export const FavoriteBorder = material(MdFavoriteBorder, 'FavoriteBorder');
export const FavoriteBorderOutlined = material(MdOutlineFavoriteBorder, 'FavoriteBorderOutlined');
export const FavoriteRounded = material(MdFavorite, 'FavoriteRounded');
export const FiberManualRecord = material(MdFiberManualRecord, 'FiberManualRecord');
export const FlagOutlined = material(MdOutlineFlag, 'FlagOutlined');
export const FormatBold = material(MdFormatBold, 'FormatBold');
export const FormatClear = material(MdFormatClear, 'FormatClear');
export const FormatItalic = material(MdFormatItalic, 'FormatItalic');
export const FormatListBulleted = material(MdFormatListBulleted, 'FormatListBulleted');
export const FormatListNumbered = material(MdFormatListNumbered, 'FormatListNumbered');
export const FormatQuote = material(MdFormatQuote, 'FormatQuote');
export const FormatUnderlined = material(MdFormatUnderlined, 'FormatUnderlined');
export const Forum = material(MdForum, 'Forum');
export const ForumRounded = material(MdForum, 'ForumRounded');
export const GridGoldenratio = material(MdGridGoldenratio, 'GridGoldenratio');
export const Group = material(MdGroup, 'Group');
export const Groups = material(MdGroups, 'Groups');
export const GroupsOutlined = material(MdOutlineGroups, 'GroupsOutlined');
export const GroupsRounded = material(MdGroups, 'GroupsRounded');
export const Handshake = material(MdHandshake, 'Handshake');
export const HealthAndSafety = material(MdHealthAndSafety, 'HealthAndSafety');
export const HelpOutline = material(MdHelpOutline, 'HelpOutline');
export const History = material(MdHistory, 'History');
export const HistoryToggleOff = material(MdHistoryToggleOff, 'HistoryToggleOff');
export const Home = material(MdHome, 'Home');
export const HourglassEmpty = material(MdHourglassEmpty, 'HourglassEmpty');
export const HowToReg = material(MdHowToReg, 'HowToReg');
export const Hub = material(MdHub, 'Hub');
export const Image = material(MdImage, 'Image');
export const ImageNotSupported = material(MdImageNotSupported, 'ImageNotSupported');
export const ImageOutlined = material(MdOutlineImage, 'ImageOutlined');
export const InfoOutlined = material(MdOutlineInfo, 'InfoOutlined');
export const InsightsRounded = material(MdInsights, 'InsightsRounded');
export const Instagram = material(FaInstagram, 'Instagram');
export const Key = material(MdKey, 'Key');
export const Leaderboard = material(MdLeaderboard, 'Leaderboard');
export const LightMode = material(MdLightMode, 'LightMode');
export const LightbulbOutlined = material(MdOutlineLightbulb, 'LightbulbOutlined');
export const Link = material(MdLink, 'Link');
export const LinkedIn = material(FaLinkedin, 'LinkedIn');
export const LocalOffer = material(MdLocalOffer, 'LocalOffer');
export const LocationOn = material(MdLocationOn, 'LocationOn');
export const Lock = material(MdLock, 'Lock');
export const LockOutlined = material(MdOutlineLock, 'LockOutlined');
export const Login = material(MdLogin, 'Login');
export const Logout = material(MdLogout, 'Logout');
export const Mail = material(MdMail, 'Mail');
export const MailOutline = material(MdMailOutline, 'MailOutline');
export const MailOutlineRounded = material(MdMailOutline, 'MailOutlineRounded');
export const ManageAccounts = material(MdManageAccounts, 'ManageAccounts');
export const MarkEmailReadRounded = material(MdMarkEmailRead, 'MarkEmailReadRounded');
export const Memory = material(MdMemory, 'Memory');
export const Menu = material(MdMenu, 'Menu');
export const MenuBook = material(MdMenuBook, 'MenuBook');
export const MoreVert = material(MdMoreVert, 'MoreVert');
export const Movie = material(MdMovie, 'Movie');
export const MusicNote = material(MdMusicNote, 'MusicNote');
export const NorthEast = material(MdNorthEast, 'NorthEast');
export const Notifications = material(MdNotifications, 'Notifications');
export const OpenInNew = material(MdOpenInNew, 'OpenInNew');
export const Palette = material(MdPalette, 'Palette');
export const PaletteRounded = material(MdPalette, 'PaletteRounded');
export const Pause = material(MdPause, 'Pause');
export const Payment = material(MdPayment, 'Payment');
export const People = material(MdPeople, 'People');
export const Percent = material(MdPercent, 'Percent');
export const Person = material(MdPerson, 'Person');
export const PersonAdd = material(MdPersonAdd, 'PersonAdd');
export const PersonAddAlt1 = material(MdPersonAddAlt1, 'PersonAddAlt1');
export const PersonAddRounded = material(MdPersonAdd, 'PersonAddRounded');
export const PersonOutline = material(MdPersonOutline, 'PersonOutline');
export const Phone = material(MdPhone, 'Phone');
export const PhotoCamera = material(MdPhotoCamera, 'PhotoCamera');
export const PhotoLibrary = material(MdPhotoLibrary, 'PhotoLibrary');
export const PlayArrow = material(MdPlayArrow, 'PlayArrow');
export const PlayArrowOutlined = material(MdOutlinePlayArrow, 'PlayArrowOutlined');
export const PlayCircleFilled = material(MdPlayCircleFilled, 'PlayCircleFilled');
export const PlayCircleFilledRounded = material(MdPlayCircleFilled, 'PlayCircleFilledRounded');
export const PlayCircleOutline = material(MdPlayCircleOutline, 'PlayCircleOutline');
export const PostAdd = material(MdPostAdd, 'PostAdd');
export const Public = material(MdPublic, 'Public');
export const PushPin = material(MdPushPin, 'PushPin');
export const Receipt = material(MdReceipt, 'Receipt');
export const ReceiptLong = material(MdReceiptLong, 'ReceiptLong');
export const ReceiptLongRounded = material(MdReceiptLong, 'ReceiptLongRounded');
export const Redeem = material(MdRedeem, 'Redeem');
export const Redo = material(MdRedo, 'Redo');
export const Refresh = material(MdRefresh, 'Refresh');
export const Repeat = material(MdRepeat, 'Repeat');
export const RepeatRounded = material(MdRepeat, 'RepeatRounded');
export const RestartAlt = material(MdRestartAlt, 'RestartAlt');
export const RocketLaunch = material(MdRocketLaunch, 'RocketLaunch');
export const RotateRight = material(MdRotateRight, 'RotateRight');
export const RssFeed = material(MdRssFeed, 'RssFeed');
export const Save = material(MdSave, 'Save');
export const Schedule = material(MdSchedule, 'Schedule');
export const ScheduleRounded = material(MdSchedule, 'ScheduleRounded');
export const Search = material(MdSearch, 'Search');
export const SearchOff = material(MdSearchOff, 'SearchOff');
export const Security = material(MdSecurity, 'Security');
export const Send = material(MdSend, 'Send');
export const SendOutlined = material(MdOutlineSend, 'SendOutlined');
export const Settings = material(MdSettings, 'Settings');
export const SettingsBrightness = material(MdSettingsBrightness, 'SettingsBrightness');
export const Share = material(MdShare, 'Share');
export const ShareOutlined = material(MdOutlineShare, 'ShareOutlined');
export const ShieldOutlined = material(MdOutlineShield, 'ShieldOutlined');
export const ShowChart = material(MdShowChart, 'ShowChart');
export const Smartphone = material(MdSmartphone, 'Smartphone');
export const SocialDistance = material(MdSocialDistance, 'SocialDistance');
export const Speed = material(MdSpeed, 'Speed');
export const Star = material(MdStar, 'Star');
export const StarBorder = material(MdStarBorder, 'StarBorder');
export const StarOutlineRounded = material(MdStarOutline, 'StarOutlineRounded');
export const StarRounded = material(MdStar, 'StarRounded');
export const Storage = material(MdStorage, 'Storage');
export const Storefront = material(MdStorefront, 'Storefront');
export const Support = material(MdSupport, 'Support');
export const SupportAgentRounded = material(MdSupportAgent, 'SupportAgentRounded');
export const SwitchAccount = material(MdSwitchAccount, 'SwitchAccount');
export const Sync = material(MdSync, 'Sync');
export const TabletMac = material(MdTabletMac, 'TabletMac');
export const Tag = material(MdTag, 'Tag');
export const TerminalRounded = material(MdTerminal, 'TerminalRounded');
export const TextFields = material(MdTextFields, 'TextFields');
export const ThumbUp = material(MdThumbUp, 'ThumbUp');
export const ThumbUpOutlined = material(MdOutlineThumbUp, 'ThumbUpOutlined');
export const ThumbUpRounded = material(MdThumbUp, 'ThumbUpRounded');
export const Timeline = material(MdTimeline, 'Timeline');
export const Timer = material(MdTimer, 'Timer');
export const Title = material(MdTitle, 'Title');
export const Today = material(MdToday, 'Today');
export const Translate = material(MdTranslate, 'Translate');
export const TravelExplore = material(MdTravelExplore, 'TravelExplore');
export const TrendingDown = material(MdTrendingDown, 'TrendingDown');
export const TrendingUp = material(MdTrendingUp, 'TrendingUp');
export const TrendingUpRounded = material(MdTrendingUp, 'TrendingUpRounded');
export const Tune = material(MdTune, 'Tune');
export const Twitter = material(FaXTwitter, 'Twitter');
export const Undo = material(MdUndo, 'Undo');
export const Upgrade = material(MdUpgrade, 'Upgrade');
export const Verified = material(MdVerified, 'Verified');
export const VideoFile = material(MdVideoFile, 'VideoFile');
export const VideoLibrary = material(MdVideoLibrary, 'VideoLibrary');
export const Videocam = material(MdVideocam, 'Videocam');
export const ViewCarousel = material(MdViewCarousel, 'ViewCarousel');
export const Visibility = material(MdVisibility, 'Visibility');
export const VisibilityOff = material(MdVisibilityOff, 'VisibilityOff');
export const VisibilityOutlined = material(MdOutlineVisibility, 'VisibilityOutlined');
export const VolumeOff = material(MdVolumeOff, 'VolumeOff');
export const VolumeUp = material(MdVolumeUp, 'VolumeUp');
export const VpnKey = material(MdVpnKey, 'VpnKey');
export const Warning = material(MdWarning, 'Warning');
export const Webhook = material(MdWebhook, 'Webhook');
export const Whatshot = material(MdWhatshot, 'Whatshot');
export const YouTube = material(FaYoutube, 'YouTube');
