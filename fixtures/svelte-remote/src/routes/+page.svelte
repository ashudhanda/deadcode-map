<script>
  import { getPosts, createPost, deletePost } from './data.remote.js';
  import NsWidget from '../lib/NsWidget.svelte';
  import TsWidget from '../lib/TsWidget.svelte';
  import ModuleWidget from '../lib/ModuleWidget.svelte';

  const posts = await getPosts();
</script>

<button onclick={() => createPost({})}>Create</button>
<button onclick={() => deletePost({ id: 1 })}>Delete</button>
{#each posts as post}
  <p>{post.title}</p>
{/each}
<NsWidget />
<TsWidget />
<ModuleWidget />
