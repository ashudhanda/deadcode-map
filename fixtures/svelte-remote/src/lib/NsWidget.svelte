<script>
  import * as remote from '../routes/ns.remote.js';

  const x = await remote.getX();
</script>

<p>{x.title}</p>
