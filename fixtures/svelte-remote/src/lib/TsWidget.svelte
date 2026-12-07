<script lang="ts">
  import { getTyped } from '../routes/typed.remote.js';

  const typed: unknown = await getTyped();
</script>

<p>{typed}</p>
