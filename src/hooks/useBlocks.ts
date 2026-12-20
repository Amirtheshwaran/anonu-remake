import { useState, useEffect } from 'react';
import { useMutation } from '@tanstack/react-query';
import { postService } from '../services/postService';
import { useAuthStore } from '../stores/useAuthStore';
import { BlockList, parseBlocks } from '../utils/blocks';

export function useBlocks() {
  const uid = useAuthStore((s) => s.user?.uid);
  const [blocks, setBlocks] = useState<BlockList>(() => parseBlocks());

  useEffect(() => {
    setBlocks(parseBlocks());
    if (!uid) return;
    return postService.subscribeBlocks(uid, (entries) => setBlocks(parseBlocks(entries)));
  }, [uid]);

  const blockMutation = useMutation({
    mutationFn: (params: { postId?: string; commentId?: string }) =>
      postService.blockAuthor(params),
  });

  return { blocks, blockAuthor: blockMutation.mutateAsync };
}
