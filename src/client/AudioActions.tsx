import { createContext, useContext } from 'react'
import type { Asset } from '../shared/contracts'
import type { SeedAudioParams } from '../shared/seedAudio'
import { UiActionMenu, UiButton } from './ui'
import { TtsIcon } from './TtsIcon'

export const AudioActionsContext = createContext<{ disabled: boolean; open: (nodeId: string, asset: Asset, purpose: SeedAudioParams['purpose']) => void } | null>(null)
export function AudioActions({ nodeId, asset }: { nodeId: string; asset: Asset }) {
  const actions = useContext(AudioActionsContext)
  if (!actions || asset.kind === 'image') return null
  if (asset.kind === 'audio') return <UiButton title="音频分轨" aria-label="音频分轨" disabled={actions.disabled} onClick={() => actions.open(nodeId, asset, 'separate')}><TtsIcon size={18} /></UiButton>
  return <UiActionMenu label="声音" disabled={actions.disabled} children={<><TtsIcon size={18} />声音</>}
    items={[{ id: 'sound', label: '视频配声', icon: <TtsIcon size={18} />, onSelect: () => actions.open(nodeId, asset, 'video-sound') },
      { id: 'dub', label: '视频翻配', icon: <TtsIcon size={18} />, onSelect: () => actions.open(nodeId, asset, 'dub') }]} />
}
