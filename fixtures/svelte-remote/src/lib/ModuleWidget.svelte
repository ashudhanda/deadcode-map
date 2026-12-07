<script context="module">
  import { moduleHelper } from './moduleHelper.js';

  export const shared = moduleHelper();
</script>

<script>
  import { getPosts } from '../routes/data.remote.js';
</script>

<p>{shared}</p>
