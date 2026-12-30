package io.github.askewmisins.cortex;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

// The interface is built into the app and never downloaded: new versions come as a new app from GitHub.
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(CortexMediaPlugin.class);
        registerPlugin(CortexFilesPlugin.class);
        registerPlugin(CortexReportPlugin.class);
        CortexReportPlugin.install(this);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
