package sample

import org.junit.jupiter.params.ParameterizedTest
import org.junit.platform.commons.annotation.ConfigurationParameter

class SampleCases {
    @ParameterizedTest
    fun sampleCase() {}
}

@ConfigurationParameter
const val SAMPLE_KEY = "sample.key"
